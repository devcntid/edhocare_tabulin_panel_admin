import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";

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
