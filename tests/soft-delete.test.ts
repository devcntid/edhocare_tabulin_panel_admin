import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

type App = typeof import("@/lib/services/app");
let svc: typeof import("@/lib/services/soft-delete"), app: App, pd: typeof import("@/lib/services/pendaftaran"), db: Client, admin: number, sa: number, hpht: string;
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));
const n = async (sql: string, p: unknown[] = []) => Number((await db.query(sql, p)).rows[0].n);
const pasien = (rm: string) => ({ no_rm: rm, nama: `Pasien ${rm}`, no_hp: "081200000001" });

/** Registration with a paid DP, so it has a bill, a deposit and a notification. */
async function daftar(rm: string) {
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ($1,$2,'081200000001') ON CONFLICT DO NOTHING", [rm, `Pasien ${rm}`]);
  const e = await app.daftarApp(pasien(rm), {
    kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht, no_hp: "081200000001",
    persetujuan_disetujui: true, versi_persetujuan: "v1", jenis_rencana: "minimum",
  }, null);
  const id = Number(e.id_pendaftaran);
  await db.query("SELECT setujui_pendaftaran($1,$2)", [id, admin]);
  await db.query("SELECT pasang_va($1,$2,$3)", [id, `88000000${String(id).padStart(8, "0")}`, admin]);
  const tg = (await db.query("SELECT id, nominal FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [id])).rows[0];
  await db.query("SELECT konfirmasi_setoran($1, today_jkt()-1, $2, $3, $4)", [id, tg.nominal, tg.id, admin]);
  return id;
}

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = (await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('k@x','K','keuangan','x') RETURNING id")).rows[0].id;
  sa = (await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('s@x','S','super_admin','x') RETURNING id")).rows[0].id;
  app = await import("@/lib/services/app");
  svc = await import("@/lib/services/soft-delete");
  pd = await import("@/lib/services/pendaftaran");
  const tab = await import("@/lib/services/tabungan");
  hpht = tab.addDays((await db.query("SELECT today_jkt()::text AS d")).rows[0].d, -70);
});

afterAll(async () => {
  await db.end();
});

describe("soft delete pendaftaran (super admin)", () => {
  it("is refused for other roles, and needs a reason", async () => {
    const id = await daftar("RM-A");
    expect(await galat(svc.hapusSoft("pendaftaran", String(id), "keuangan", admin, "uji"))).toMatchObject({ status: 403 });
    expect(await galat(svc.hapusSoft("pendaftaran", String(id), "admin_program", admin, "uji"))).toMatchObject({ status: 403 });
    expect(await galat(svc.hapusSoft("pendaftaran", String(id), "super_admin", sa, "  "))).toMatchObject({ status: 422 });
    expect(await galat(svc.hapusSoft("kanal", "1", "super_admin", sa, "uji"))).toMatchObject({ status: 404 });
    expect(await n("SELECT count(*)::int AS n FROM pendaftaran WHERE id = $1 AND dihapus_pada IS NULL", [id])).toBe(1);
  });

  it("hides the registration and its bills everywhere, keeps the ledger, and blocks writes", async () => {
    const id = await daftar("RM-B");
    const lain = await daftar("RM-C");
    const trx = await n("SELECT count(*)::int AS n FROM transaksi WHERE pendaftaran_id = $1", [id]);
    await svc.hapusSoft("pendaftaran", String(id), "super_admin", sa, "data uji");

    expect((await pd.daftar({ q: "RM-B" })).rows).toHaveLength(0);
    expect((await pd.daftar({ q: "RM-C" })).rows).toHaveLength(1);
    expect(await galat(pd.detail(id))).toMatchObject({ status: 404 });
    expect(await n("SELECT count(*)::int AS n FROM v_tagihan_status WHERE pendaftaran_id = $1", [id])).toBe(0);
    expect(await n("SELECT count(*)::int AS n FROM v_tagihan_status WHERE pendaftaran_id = $1", [lain])).toBeGreaterThan(0);
    expect(await n("SELECT count(*)::int AS n FROM v_bill WHERE pendaftaran_id = $1", [id])).toBe(0);
    expect(await app.pendaftaranSaya(pasien("RM-B"))).toMatchObject({ status_pendaftaran: "belum_terdaftar" });
    // the ledger itself is untouched and still append-only
    expect(await n("SELECT count(*)::int AS n FROM transaksi WHERE pendaftaran_id = $1", [id])).toBe(trx);
    await expect(db.query("DELETE FROM transaksi WHERE pendaftaran_id = $1", [id])).rejects.toThrow(/APPEND_ONLY/);
    // every write path locks the registration first
    await expect(db.query("SELECT konfirmasi_setoran($1, today_jkt()-1, 1000000, NULL, $2)", [id, admin])).rejects.toThrow(/TIDAK_DITEMUKAN/);
    const a = (await db.query("SELECT sebelum, sesudah FROM audit_log WHERE aksi = 'hapus_soft' AND entitas = 'pendaftaran' AND entitas_id = $1", [id])).rows[0];
    expect(a.sesudah).toMatchObject({ alasan: "data uji" });
    expect(Number(a.sesudah.transaksi)).toBe(trx);
  });

  it("lets the patient register again, and restore respects the one-live-registration rule", async () => {
    const lama = await daftar("RM-D");
    await svc.hapusSoft("pendaftaran", String(lama), "super_admin", sa, "daftar ulang");
    const baru = await daftar("RM-D");
    expect(baru).not.toBe(lama);
    expect(await galat(svc.pulihkan("pendaftaran", String(lama), "super_admin", sa))).toMatchObject({ status: 409, code: "DUPLIKAT" });
    expect(await galat(svc.pulihkan("pendaftaran", String(lama), "keuangan", admin))).toMatchObject({ status: 403 });
    await svc.hapusSoft("pendaftaran", String(baru), "super_admin", sa, "uji lagi");
    await svc.pulihkan("pendaftaran", String(lama), "super_admin", sa);
    expect((await pd.daftar({ q: "RM-D" })).rows.map((r) => r.id)).toEqual([lama]);
    expect(await n("SELECT count(*)::int AS n FROM v_tagihan_status WHERE pendaftaran_id = $1", [lama])).toBeGreaterThan(0);
    expect(await galat(svc.pulihkan("pendaftaran", String(lama), "super_admin", sa))).toMatchObject({ status: 404 });
  });

  it("lists hidden data for the restore page", async () => {
    const d = await svc.daftarTerhapus();
    expect(d.pendaftaran.some((p) => p.no_rm === "RM-B" && p.alasan_hapus === "data uji")).toBe(true);
  });
});

describe("soft delete pasien", () => {
  it("is refused while the patient still has registrations, then hides the patient", async () => {
    const id = await daftar("RM-E");
    expect(await galat(svc.hapusSoft("pasien", "RM-E", "super_admin", sa, "uji"))).toMatchObject({ status: 409, code: "TERPAKAI" });
    await svc.hapusSoft("pendaftaran", String(id), "super_admin", sa, "uji");
    await svc.hapusSoft("pasien", "RM-E", "super_admin", sa, "uji");
    expect(await n("SELECT count(*)::int AS n FROM pasien_aktif WHERE no_rm = 'RM-E'")).toBe(0);
    expect(await n("SELECT count(*)::int AS n FROM pasien WHERE no_rm = 'RM-E'")).toBe(1);
    // the registration cannot come back before the patient does
    expect(await galat(svc.pulihkan("pendaftaran", String(id), "super_admin", sa))).toMatchObject({ status: 409 });
    await svc.pulihkan("pasien", "RM-E", "super_admin", sa);
    await svc.pulihkan("pendaftaran", String(id), "super_admin", sa);
    expect(await n("SELECT count(*)::int AS n FROM pasien_aktif WHERE no_rm = 'RM-E'")).toBe(1);
  });
});

describe("cancel one transaction (not deleted: koreksi)", () => {
  it("restores the bill and the balance without touching the old row", async () => {
    const id = await daftar("RM-F");
    const t = (await db.query("SELECT id, tagihan_id, nominal_transaksi FROM transaksi WHERE pendaftaran_id = $1 AND nominal_transaksi > 0", [id])).rows[0];
    await db.query("SELECT koreksi_setoran($1, 'salah input', $2)", [t.id, admin]);
    expect((await db.query("SELECT status FROM tagihan WHERE id = $1", [t.tagihan_id])).rows[0].status).toBe("belum_dibayar");
    expect(await n("SELECT saldo::int AS n FROM v_saldo WHERE pendaftaran_id = $1", [id])).toBe(0);
    expect(await n("SELECT count(*)::int AS n FROM transaksi WHERE pendaftaran_id = $1", [id])).toBe(2);
  });
});
