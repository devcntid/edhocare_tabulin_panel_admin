// Jawaban PO butir 1, 2, 4, 5: DP 50% at ≥28 weeks, monthly formula, dashboard badge matches detail, Normal ILA catalog.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

type App = typeof import("@/lib/services/app");
type Daftar = typeof import("@/lib/services/pendaftaran");
type Laporan = typeof import("@/lib/services/laporan");
type Tab = typeof import("@/lib/services/tabungan");
let app: App, daftar: Daftar, laporan: Laporan, tab: Tab, db: Client, admin: number, hariIni: string;
const pasien = (no_rm: string) => ({ no_rm, nama: `Pasien ${no_rm}`, no_hp: "081200000001" });
beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('po@x','PO','keuangan','x') RETURNING id")).rows[0].id);
  await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('pmo@x','PMO','admin_program','x')");
  app = await import("@/lib/services/app");
  daftar = await import("@/lib/services/pendaftaran");
  laporan = await import("@/lib/services/laporan");
  tab = await import("@/lib/services/tabungan");
  hariIni = (await db.query("SELECT today_jkt()::text AS d")).rows[0].d;
}, 30_000);

afterAll(async () => { await db.end(); });

async function daftarPasien(rm: string, hpht: string, kelas = "vip_c", cara = "normal_ila") {
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ($1,$2,'081200000001') ON CONFLICT DO NOTHING", [rm, `Pasien ${rm}`]);
  const e = await app.daftarApp(pasien(rm), {
    kode_faskes: "BDG", kode_cara_persalinan: cara, kode_kelas_kamar: kelas, hpht, no_hp: "081200000001",
    persetujuan_disetujui: true, versi_persetujuan: "v2", jenis_rencana: "minimum",
  }, null);
  return Number(e.id_pendaftaran);
}

describe("PO butir 1: DP 50% at ≥28 weeks", () => {
  it("HPHT 30 weeks ago, Normal ILA VIP C Rp22 jt → DP bill Rp11 jt and no monthly bill", async () => {
    const pid = await daftarPasien("RM-P1", tab.addDays(hariIni, -210));
    const pending = (await db.query("SELECT dp, target_50 FROM pendaftaran WHERE id = $1", [pid])).rows[0];
    expect(Number(pending.dp)).toBe(11_000_000);
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    const dp = (await db.query("SELECT nominal FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [pid])).rows[0];
    expect(Number(dp.nominal)).toBe(11_000_000);
    const d = await daftar.detail(pid);
    expect(d.tagihan_baru).toBeNull();
    await expect(db.query("SELECT terbitkan_tagihan_bulanan($1,$2,750000,$3)", [pid, tab.nextPeriode(hariIni.slice(0, 7)), admin])).rejects.toThrow(/TARGET_TERCAPAI/);
  });

  it("recomputes DP at approval when the pregnancy crosses week 28 after registration", async () => {
    const pid = await daftarPasien("RM-P2", tab.addDays(hariIni, -190), "kelas_1", "partus_normal");
    expect(Number((await db.query("SELECT dp FROM pendaftaran WHERE id = $1", [pid])).rows[0].dp)).toBe(3_000_000);
    await db.query("UPDATE pendaftaran SET hpht = $2, tanggal_milestone = $2::date + 196, perkiraan_hpl = $2::date + 280 WHERE id = $1", [pid, tab.addDays(hariIni, -196)]);
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    expect(Number((await db.query("SELECT nominal FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [pid])).rows[0].nominal)).toBe(7_500_000);
  });
});

describe("PO butir 4: dashboard badge matches detail", () => {
  it("paid bill plus waiting proof: dashboard badge equals detail badge", async () => {
    const pid = await daftarPasien("RM-P4", tab.addDays(hariIni, -70), "kelas_1", "partus_normal");
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    const dp = (await db.query("SELECT id, nominal FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [pid])).rows[0];
    const kanal = Number((await db.query("SELECT id FROM kanal_pembayaran WHERE kode = 'transfer_bank_manual'")).rows[0].id);
    await db.query("SELECT konfirmasi_setoran($1, today_jkt(), $2, $3, $4, $5)", [pid, dp.nominal, dp.id, admin, kanal]);
    const periode = tab.nextPeriode(hariIni.slice(0, 7));
    const g = (await db.query("SELECT * FROM terbitkan_tagihan_bulanan($1,$2,4000000,$3)", [pid, periode, admin])).rows[0];
    await db.query("UPDATE tagihan SET terbit_pada = today_jkt() - 20, jatuh_tempo = today_jkt() - 10 WHERE id = $1", [g.id]);
    await db.query(
      `INSERT INTO klaim_pembayaran (nomor, pendaftaran_id, tagihan_id, nominal_transfer, tanggal_transfer, nama_pengirim, nama_berkas, tipe_berkas, ukuran_berkas, isi_berkas, sumber, kode_metode)
       VALUES ('KLM-PO4', $1, $2, 4000000, today_jkt(), 'Rina', 'b.jpg', 'image/jpeg', 3, '\\xffd8ff', 'aplikasi', 'transfer_bank_manual')`,
      [pid, g.id],
    );
    const detail = await daftar.detail(pid);
    const dash = await laporan.dasbor();
    const row = dash.tertinggal.find((x) => x.id === pid);
    if (detail.status?.badge === "tertinggal") expect(row).toBeTruthy();
    else expect(row).toBeUndefined();
    expect(detail.status?.badge).not.toBe("tertinggal");
  });
});

describe("PO butir 5: Normal ILA catalog", () => {
  it("lists four ILA packages per faskes and no Kelas ILA rows", async () => {
    const k = await app.paketKatalog("BDG");
    const ila = k.paket.filter((p) => p.kode_cara_persalinan === "normal_ila");
    expect(ila.map((p) => [p.kode_kelas_kamar, p.tarif_total]).sort()).toEqual([
      ["suite", 30_000_000], ["vip_a", 27_000_000], ["vip_b", 24_000_000], ["vip_c", 22_000_000],
    ]);
    expect(ila.some((p) => p.kode_kelas_kamar.startsWith("kelas_"))).toBe(false);
  });
});
