import { z } from "zod";
import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";

export const pasienSchema = z.object({
  no_rm: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(30, "Maksimal 30 karakter."),
  nama: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(80, "Maksimal 80 karakter."),
  no_hp: z.string("Field ini wajib diisi.").trim().regex(/^[0-9]{10,13}$/, "Nomor HP harus 10 sampai 13 digit angka."),
});

/** Adds a patient from the panel (staff typing what the hospital's patient data says). Same table the integration API and the app read. */
export async function buatPasien(raw: unknown, adminId: number) {
  const b = pasienSchema.parse(raw);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("INSERT INTO pasien (no_rm, nama, no_hp) VALUES ($1,$2,$3)", [b.no_rm, b.nama, b.no_hp]);
    await c.query("SELECT catat_audit($1,'buat','pasien',NULL,NULL,$2)", [adminId, JSON.stringify(b)]);
    await c.query("COMMIT");
    return b;
  } catch (e) {
    await c.query("ROLLBACK");
    if ((e as { code?: string }).code === "23505") throw new ApiError(409, "DUPLIKAT", "No. RM ini sudah terdaftar.", { no_rm: "Sudah terdaftar." });
    throw e;
  } finally {
    c.release();
  }
}
