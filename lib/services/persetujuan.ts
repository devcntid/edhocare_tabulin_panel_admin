// Consent text shown on the app's Persetujuan step (E-01 teks_persetujuan / paragraf_persetujuan / versi_persetujuan).
// Stored in teks_persetujuan (migration 0023), one immutable row per version; the newest row is active. Saving a change creates
// the next version, so E-04 with an older version gets 409 VERSI_PERSETUJUAN_BERUBAH and the patient re-agrees. The app only renders.
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";

export type Persetujuan = { versi: string; paragraf: string[]; catatan: string; dibuat_pada: string; admin_nama: string | null };

const SELECT = `SELECT t.versi, t.paragraf, t.catatan, t.dibuat_pada, a.nama AS admin_nama
                  FROM teks_persetujuan t LEFT JOIN pengguna_admin a ON a.id = t.dibuat_oleh`;

const baris = (r: Record<string, unknown>): Persetujuan => ({
  versi: String(r.versi), paragraf: (r.paragraf as unknown[]).map(String), catatan: String(r.catatan),
  dibuat_pada: String(r.dibuat_pada), admin_nama: (r.admin_nama as string | null) ?? null,
});

/** Active consent (newest version). */
export async function persetujuanAktif(): Promise<Persetujuan> {
  const r = (await pool.query(`${SELECT} ORDER BY t.id DESC LIMIT 1`)).rows[0];
  if (!r) throw new ApiError(503, "PERSETUJUAN_BELUM_ADA", "Teks persetujuan belum diisi.");
  return baris(r);
}

/** All versions, newest first, for the panel history. */
export async function riwayatPersetujuan(): Promise<Persetujuan[]> {
  return (await pool.query(`${SELECT} ORDER BY t.id DESC LIMIT 50`)).rows.map(baris);
}

const schema = z.object({
  paragraf: z.array(z.string().trim().max(2000, "Satu paragraf paling banyak 2000 karakter."))
    .transform((xs) => xs.filter((x) => x.length > 0))
    .pipe(z.array(z.string()).min(1, "Isi minimal satu paragraf.").max(30, "Paling banyak 30 paragraf.")),
  catatan: z.string("Catatan wajib diisi.").trim().min(1, "Catatan wajib diisi.").max(500),
});

/** Save a new version. Identical text is refused so the version does not bump for nothing. */
export async function ubahPersetujuan(raw: unknown, adminId: number) {
  const b = schema.parse(raw);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("LOCK TABLE teks_persetujuan IN EXCLUSIVE MODE");
    const lama = (await c.query("SELECT id, versi, paragraf FROM teks_persetujuan ORDER BY id DESC LIMIT 1")).rows[0];
    if (lama && JSON.stringify(lama.paragraf) === JSON.stringify(b.paragraf)) {
      throw new ApiError(422, "VALIDASI", "Teks sama dengan versi aktif.", { paragraf: "Teks belum berubah dari versi aktif." });
    }
    const versi = `v${lama ? Number(String(lama.versi).slice(1)) + 1 : 1}`;
    const id = Number((await c.query(
      "INSERT INTO teks_persetujuan (versi, paragraf, catatan, dibuat_oleh) VALUES ($1, $2::jsonb, $3, $4) RETURNING id",
      [versi, JSON.stringify(b.paragraf), b.catatan, adminId])).rows[0].id);
    await c.query("SELECT catat_audit($1,'ubah_persetujuan','teks_persetujuan',$2,$3,$4)", [
      adminId, id, lama ? JSON.stringify({ versi: lama.versi }) : null, JSON.stringify({ versi, catatan: b.catatan }),
    ]);
    await c.query("COMMIT");
    return { versi };
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
