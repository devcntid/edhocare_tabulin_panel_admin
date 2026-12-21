// Consent text editable in the panel (migration 0023): E-01 serves the active version, saving bumps the version,
// E-04 with the old version gets 409, identical text and empty catatan are refused. Also checks the Transfer-first method order.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

let db: Client, admin: number, hariIni: string;
type App = typeof import("@/lib/services/app");
type Setuju = typeof import("@/lib/services/persetujuan");
let app: App, setuju: Setuju;
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('s@x','S','super_admin','x') RETURNING id")).rows[0].id);
  app = await import("@/lib/services/app");
  setuju = await import("@/lib/services/persetujuan");
  hariIni = (await db.query("SELECT today_jkt()::text AS d")).rows[0].d;
}, 30_000);

afterAll(async () => { await db.end(); });

describe("teks persetujuan", () => {
  it("E-01 serves the active consent version from the database as paragraphs", async () => {
    const p = await app.program();
    expect(p.versi_persetujuan).toBe("v2");
    expect(p.teks_persetujuan).toContain("paling lambat 2 hari kerja setelah bukti lengkap");
    expect(p.paragraf_persetujuan.length).toBe(5);
    expect(p.teks_persetujuan).toContain("transfer bank atau tunai di kasir RS");
    expect(p.teks_persetujuan).not.toContain("[ISI");
  });

  it("refuses empty catatan and unchanged text", async () => {
    const v1 = (await setuju.persetujuanAktif()).paragraf;
    expect(await galat(setuju.ubahPersetujuan({ paragraf: ["Baru"], catatan: " " }, admin))).toMatchObject({ status: 422 });
    expect(await galat(setuju.ubahPersetujuan({ paragraf: v1, catatan: "sama" }, admin))).toMatchObject({ status: 422 });
    expect(await galat(setuju.ubahPersetujuan({ paragraf: ["", "  "], catatan: "kosong" }, admin))).toMatchObject({ status: 422 });
  });

  it("saving bumps the version, keeps history, and E-04 with the old version gets 409", async () => {
    expect(await setuju.ubahPersetujuan({ paragraf: ["Paragraf satu.", "", "Paragraf dua."], catatan: "Surat legal 01" }, admin)).toEqual({ versi: "v3" });
    const p = await app.program();
    expect(p.versi_persetujuan).toBe("v3");
    expect(p.paragraf_persetujuan).toEqual(["Paragraf satu.", "Paragraf dua."]);
    const riwayat = await setuju.riwayatPersetujuan();
    expect(riwayat.map((r) => r.versi)).toEqual(["v3", "v2", "v1"]);
    expect(riwayat[0]).toMatchObject({ catatan: "Surat legal 01", admin_nama: "S" });
    expect(Number((await db.query("SELECT count(*) FROM audit_log WHERE aksi = 'ubah_persetujuan'")).rows[0].count)).toBe(1);

    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-S','Pasien S','081200000001')");
    const tab = await import("@/lib/services/tabungan");
    const body = (versi: string) => ({
      kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht: tab.addDays(hariIni, -70), no_hp: "081200000001",
      persetujuan_disetujui: true, versi_persetujuan: versi, jenis_rencana: "minimum",
    });
    const pas = { no_rm: "RM-S", nama: "Pasien S", no_hp: "081200000001" };
    expect(await galat(app.daftarApp(pas, body("v2"), null))).toMatchObject({ status: 409, code: "VERSI_PERSETUJUAN_BERUBAH" });
    const e = await app.daftarApp(pas, body("v3"), null);
    expect(e.versi_persetujuan).toBe("v3");
  });

  it("rows are append-only", async () => {
    await expect(db.query("UPDATE teks_persetujuan SET catatan = 'x'")).rejects.toThrow();
  });
});

describe("payment method order", () => {
  it("Transfer bank comes before Tunai di kasir RS", async () => {
    const r = (await db.query("SELECT kode FROM kanal_pembayaran WHERE kode IN ('transfer_bank_manual','tunai') ORDER BY urutan, id")).rows.map((x) => x.kode);
    expect(r).toEqual(["transfer_bank_manual", "tunai"]);
  });
});
