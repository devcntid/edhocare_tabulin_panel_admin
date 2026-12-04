import { z } from "zod";
import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";
import { hpValid } from "@/lib/telepon";

export type ProfilPasien = { nama: string; no_hp: string | null };

/**
 * Makes sure the patient behind a verified Portal login exists in Tabulin. Idempotent: an existing patient is left as is (name and phone
 * are never overwritten); a deactivated one is refused (409). Only a new patient needs a name from the Portal; the phone is optional (the Portal masks it) and is filled at registration.
 */
export async function pastikanPasien(no_rm: string, profil: ProfilPasien): Promise<{ dibuat: boolean }> {
  const ada = (await pool.query<{ dihapus_pada: Date | null; nama: string }>("SELECT dihapus_pada, nama FROM pasien WHERE no_rm = $1", [no_rm])).rows[0];
  if (ada) {
    if (ada.dihapus_pada) throw new ApiError(409, "PASIEN_DIHAPUS", "Akun Tabulin Anda sedang dinonaktifkan. Silakan hubungi RS Edelweiss.");
    await catatNamaTidakCocok(no_rm, ada.nama, profil.nama);
    return { dibuat: false };
  }
  const nama = profil.nama.trim().slice(0, 80);
  if (!nama) throw new ApiError(422, "PROFIL_TIDAK_LENGKAP", "Profil akun belum lengkap. Lengkapi nama di akun Anda.");
  const baru = await pool.query("INSERT INTO pasien (no_rm, nama, no_hp) VALUES ($1,$2,$3) ON CONFLICT (no_rm) DO NOTHING RETURNING no_rm", [no_rm, nama, profil.no_hp]);
  if (!baru.rowCount) return pastikanPasien(no_rm, profil); // created by a parallel request: re-check (deactivated, etc.)
  await pool.query("SELECT catat_audit(NULL,'buat','pasien',NULL,NULL,$1)", [JSON.stringify({ no_rm, sumber: "aplikasi" })]);
  return { dibuat: true };
}

const rapikan = (n: string) => n.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * A patient created by an admin may be linked to the wrong No. RM. When the Portal name differs from the stored one, leave an audit row
 * (once per distinct Portal name) so staff can check it. Login is never blocked by this.
 */
async function catatNamaTidakCocok(no_rm: string, tersimpan: string, portal: string) {
  if (!rapikan(portal) || rapikan(portal) === rapikan(tersimpan)) return;
  const sudah = await pool.query("SELECT 1 FROM audit_log WHERE aksi = 'nama_tidak_cocok' AND sesudah->>'no_rm' = $1 AND sesudah->>'nama_portal' = $2 LIMIT 1", [no_rm, portal.trim()]);
  if (sudah.rowCount) return;
  await pool.query("SELECT catat_audit(NULL,'nama_tidak_cocok','pasien',NULL,NULL,$1)", [JSON.stringify({ no_rm, nama_tersimpan: tersimpan, nama_portal: portal.trim() })]);
}

/** Panel quick-add. Same rules as the patient created by the registration form (`sisip`): the phone is optional and normalised by lib/telepon.ts. */
export const pasienSchema = z.object({
  no_rm: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(30, "Maksimal 30 karakter."),
  nama: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(80, "Maksimal 80 karakter."),
  no_hp: z.string().trim().max(30, "Maksimal 30 karakter.").refine((v) => !v || hpValid(v) !== null, "Nomor HP harus 10 sampai 13 digit angka.").optional(),
});

/**
 * Adds a patient from the panel (staff typing what the hospital's patient data says). Same table the integration API and the app read.
 * Phone is optional (filled at registration when missing). An existing No. RM is refused (409 DUPLIKAT), a deactivated one with PASIEN_DIHAPUS.
 * Writes an audit row (`buat` pasien, sumber admin) in the same transaction.
 */
export async function buatPasien(raw: unknown, adminId: number) {
  const b = pasienSchema.parse(raw);
  const hp = b.no_hp ? hpValid(b.no_hp) : null;
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("INSERT INTO pasien (no_rm, nama, no_hp) VALUES ($1,$2,$3)", [b.no_rm, b.nama, hp]);
    await c.query("SELECT catat_audit($1,'buat','pasien',NULL,NULL,$2)", [adminId, JSON.stringify({ no_rm: b.no_rm, nama: b.nama, sumber: "admin" })]);
    await c.query("COMMIT");
    return { no_rm: b.no_rm, nama: b.nama, no_hp: hp };
  } catch (e) {
    await c.query("ROLLBACK");
    if ((e as { code?: string }).code === "23505") {
      const hapus = (await pool.query("SELECT dihapus_pada FROM pasien WHERE no_rm = $1", [b.no_rm])).rows[0]?.dihapus_pada;
      if (hapus) throw new ApiError(409, "PASIEN_DIHAPUS", "Pasien ini dinonaktifkan. Pulihkan dari Data terhapus terlebih dahulu.", { no_rm: "Pasien dinonaktifkan." });
      throw new ApiError(409, "DUPLIKAT", "No. RM ini sudah terdaftar.", { no_rm: "Sudah terdaftar." });
    }
    throw e;
  } finally {
    c.release();
  }
}
