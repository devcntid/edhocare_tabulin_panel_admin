// Phase 5 (exec plan tabulin-review-fixes-2026-12-04): admin and CSV registrations use the app billing model, record consent as 'admin',
// can create the patient, and look the same to the app as an app registration.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

type Pend = typeof import("@/lib/services/pendaftaran");
type App = typeof import("@/lib/services/app");
let pend: Pend, app: App, db: Client, admin: number, hpht: string;
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));
const form = (o: Record<string, unknown> = {}) => ({
  no_rm: "RM-A", nama: "Siti Aminah", no_hp: "081234567890", faskes_id: 0, cara_persalinan: "Partus Normal", kelas_kamar: "Kelas 1",
  jenis_rencana: "disarankan", hpht, persetujuan_disetujui: true, versi_persetujuan: "v1", ...o,
});
const buat = async (o: Record<string, unknown> = {}) => pend.buat(pend.buatSchema.parse(form(o)), admin);
const lihat = (rm: string, nama = "Siti Aminah", no_hp: string | null = null) => ({ no_rm: rm, nama, no_hp });
const H = "no_rm,nama,no_hp,kode_faskes,cara_persalinan,kelas_kamar,jenis_rencana,hpht\n";

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('a@x','A','admin_program','x') RETURNING id")).rows[0].id);
  pend = await import("@/lib/services/pendaftaran");
  app = await import("@/lib/services/app");
  const tab = await import("@/lib/services/tabungan");
  hpht = tab.addDays((await db.query("SELECT today_jkt()::text AS d")).rows[0].d, -70);
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-OLD','Lama','081200000001')");
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-NOHP','Tanpa HP',NULL)");
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-APP','Pasien App','081200000002')");
});
afterAll(async () => { await db.end(); });

describe("admin registration (phase 5)", () => {
  it("creates a new patient and a registration with plan, consent source and admin", async () => {
    const fid = Number((await db.query("SELECT id FROM faskes WHERE kode = 'BDG'")).rows[0].id);
    const { id } = await buat({ faskes_id: fid });
    expect((await db.query("SELECT nama, no_hp FROM pasien WHERE no_rm = 'RM-A'")).rows[0]).toEqual({ nama: "Siti Aminah", no_hp: "081234567890" });
    const r = (await db.query("SELECT jenis_rencana, jumlah_cicilan, persetujuan_versi, persetujuan_sumber, persetujuan_admin_id, persetujuan_pada, no_hp, status_pendaftaran FROM pendaftaran WHERE id = $1", [id])).rows[0];
    expect(r).toMatchObject({ jenis_rencana: "disarankan", jumlah_cicilan: null, persetujuan_versi: "v1", persetujuan_sumber: "admin", persetujuan_admin_id: admin, no_hp: "081234567890", status_pendaftaran: "menunggu_verifikasi" });
    expect(Number.isNaN(Date.parse(r.persetujuan_pada))).toBe(false);
    expect((await db.query("SELECT 1 FROM audit_log WHERE aksi = 'buat' AND entitas = 'pasien'")).rowCount).toBe(1);
  });

  it("uses the stored patient: name read-only, stored phone kept", async () => {
    const fid = Number((await db.query("SELECT id FROM faskes WHERE kode = 'BDG'")).rows[0].id);
    const { id } = await buat({ faskes_id: fid, no_rm: "RM-OLD", nama: "Nama Lain", no_hp: "089999999999" });
    expect((await db.query("SELECT nama, no_hp FROM pendaftaran WHERE id = $1", [id])).rows[0]).toEqual({ nama: "Lama", no_hp: "081200000001" });
  });

  it("takes and normalises the phone only when the patient has none, with the 10 to 13 digit rule", async () => {
    const fid = Number((await db.query("SELECT id FROM faskes WHERE kode = 'BDG'")).rows[0].id);
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-NOHP", no_hp: "" }))).toMatchObject({ status: 422, fields: { no_hp: expect.any(String) } });
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-NOHP", no_hp: "0812345" }))).toMatchObject({ status: 422, fields: { no_hp: expect.any(String) } });
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-BARU", nama: "", no_hp: "081234567890" }))).toMatchObject({ fields: { nama: expect.any(String) } });
    const { id } = await buat({ faskes_id: fid, no_rm: "RM-NOHP", no_hp: "+62 812-3456-7000" });
    expect((await db.query("SELECT no_hp FROM pasien WHERE no_rm = 'RM-NOHP'")).rows[0].no_hp).toBe("081234567000");
    expect((await db.query("SELECT no_hp FROM pendaftaran WHERE id = $1", [id])).rows[0].no_hp).toBe("081234567000");
    expect(pend.normalHp("8123456789")).toBe("08123456789");
  });

  it("refuses without the consent checkbox, with a stale version, and keeps DUPLIKAT for a second live registration", async () => {
    const fid = Number((await db.query("SELECT id FROM faskes WHERE kode = 'BDG'")).rows[0].id);
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-X", persetujuan_disetujui: false }))).toMatchObject({ status: 422, fields: { persetujuan_disetujui: expect.any(String) } });
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-X", jenis_rencana: "cicilan" }))).toMatchObject({ status: 422, fields: { jenis_rencana: expect.any(String) } });
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-X", versi_persetujuan: "v0" }))).toMatchObject({ status: 409, code: "VERSI_PERSETUJUAN_BERUBAH" });
    expect(await galat(buat({ faskes_id: fid, no_rm: "RM-A" }))).toMatchObject({ status: 409, code: "DUPLIKAT" });
  });

  it("CSV: one confirmation writes the same consent record on every row; without it nothing is written", async () => {
    const impor = await import("@/lib/services/impor");
    const csv = H + `RM-C1,Budi,081311111111,BDG,Partus Normal,Kelas 1,minimum,${hpht}\n` + `RM-C2,Ani,081322222222,BDG,Partus Normal,Kelas 1,disarankan,${hpht}\n`;
    expect(await galat(impor.imporPendaftaran(csv, { adminId: admin, periksa: false }))).toMatchObject({ status: 422, fields: { persetujuan: expect.any(String) } });
    expect((await db.query("SELECT 1 FROM pasien WHERE no_rm LIKE 'RM-C%'")).rowCount).toBe(0);
    expect(await impor.imporPendaftaran(csv, { adminId: admin, periksa: true })).toMatchObject({ valid: 2, dibuat: 0, galat: [] });
    expect(await galat(impor.imporPendaftaran(csv, { adminId: admin, periksa: false, versiPersetujuan: "v0" }))).toMatchObject({ status: 409 });
    expect(await impor.imporPendaftaran(csv, { adminId: admin, periksa: false, versiPersetujuan: "v1" })).toMatchObject({ dibuat: 2, galat: [] });
    const rows = (await db.query("SELECT jenis_rencana, jumlah_cicilan, persetujuan_versi, persetujuan_sumber, persetujuan_admin_id, persetujuan_pada FROM pendaftaran WHERE no_rm LIKE 'RM-C%' ORDER BY no_rm")).rows;
    expect(rows.map((r) => r.jenis_rencana)).toEqual(["minimum", "disarankan"]);
    for (const r of rows) expect(r).toMatchObject({ jumlah_cicilan: null, persetujuan_versi: "v1", persetujuan_sumber: "admin", persetujuan_admin_id: admin });
    expect(rows[0].persetujuan_pada).toBe(rows[1].persetujuan_pada);
    expect((await db.query("SELECT nama FROM pasien WHERE no_rm = 'RM-C1'")).rows[0].nama).toBe("Budi");
  });

  it("an app registration records source 'app' with no admin", async () => {
    await app.daftarApp({ no_rm: "RM-APP", nama: "Pasien App", no_hp: "081200000002" } as never, {
      kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht, no_hp: "081200000002",
      persetujuan_disetujui: true, versi_persetujuan: "v1", jenis_rencana: "disarankan",
    }, null);
    expect((await db.query("SELECT persetujuan_sumber, persetujuan_admin_id FROM pendaftaran WHERE no_rm = 'RM-APP'")).rows[0]).toEqual({ persetujuan_sumber: "app", persetujuan_admin_id: null });
  });

  it("the app sees an admin registration exactly like an app one (me, bills, pesan_status)", async () => {
    const SAYA = (rm: string, nama: string) => ({ no_rm: rm, nama, no_hp: "081200000002" }) as never;
    const idA = Number((await db.query("SELECT id FROM pendaftaran WHERE no_rm = 'RM-A'")).rows[0].id);
    const idP = Number((await db.query("SELECT id FROM pendaftaran WHERE no_rm = 'RM-APP'")).rows[0].id);
    const shape = (v: unknown): unknown => Array.isArray(v) ? (v.length ? [shape(v[0])] : []) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, shape(x)])) : v === null ? "null" : typeof v;
    for (const id of [idA, idP]) await db.query("SELECT setujui_pendaftaran($1,$2)", [id, admin]);
    const a = await app.pendaftaranSaya(SAYA("RM-A", "Siti Aminah"));
    const p = await app.pendaftaranSaya(SAYA("RM-APP", "Pasien App"));
    expect(a).toMatchObject({ status_pendaftaran: "aktif", jenis_rencana: "disarankan" });
    expect(shape({ ...a, profil: undefined })).toEqual(shape({ ...p, profil: undefined }));
    const u = new globalThis.URL("http://x/bills");
    const ba = await app.tagihanList(SAYA("RM-A", "Siti Aminah"), u, { limit: 20, offset: 0 });
    const bp = await app.tagihanList(SAYA("RM-APP", "Pasien App"), u, { limit: 20, offset: 0 });
    expect(ba).toHaveLength(1);
    expect(ba[0]).toMatchObject({ jenis_tagihan: "dp", status_tagihan: "belum_dibayar" });
    expect(shape(ba)).toEqual(shape(bp));
    expect(ba[0].pembayaran.pesan_status).toEqual(bp[0].pembayaran.pesan_status);
    expect(typeof ba[0].pembayaran.pesan_status.teks).toBe("string");
  });
});

describe("first app login after admin registration", () => {
  it("writes nama_tidak_cocok once on a different Portal name and does not block", async () => {
    const { pastikanPasien } = await import("@/lib/services/pasien");
    expect(await pastikanPasien("RM-A", { nama: "  siti   aminah ", no_hp: null })).toEqual({ dibuat: false });
    expect((await db.query("SELECT 1 FROM audit_log WHERE aksi = 'nama_tidak_cocok'")).rowCount).toBe(0);
    expect(await pastikanPasien("RM-A", { nama: "Orang Lain", no_hp: null })).toEqual({ dibuat: false });
    await pastikanPasien("RM-A", lihat("RM-A", "Orang Lain"));
    const r = (await db.query("SELECT sesudah FROM audit_log WHERE aksi = 'nama_tidak_cocok'")).rows;
    expect(r).toHaveLength(1);
    expect(r[0].sesudah).toEqual({ no_rm: "RM-A", nama_tersimpan: "Siti Aminah", nama_portal: "Orang Lain" });
  });
});
