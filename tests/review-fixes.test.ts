// Review fixes 2026-12-04 (exec plan tabulin-review-fixes-2026-12-04, phase 3 and 4): admin session audience, selesai with a pending claim,
// idempotency mismatch, patient cancels a pending proof, 403 PASIEN_DIHAPUS, setoran off, claims feature off.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

type App = typeof import("@/lib/services/app");
type Klaim = typeof import("@/lib/services/klaim");
let app: App, klaim: Klaim, db: Client, admin: number, hariIni: string;
const pasien = (no_rm: string) => ({ no_rm, nama: `Pasien ${no_rm}`, no_hp: "081200000001" });
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function formApp(id_tagihan: string, o: Record<string, string> = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ id_tagihan, kode_metode: "transfer_bank_manual", nama_pengirim: "Rina", tanggal_transfer: hariIni, ...o })) f.set(k, v);
  f.set("file_bukti", new File([new Uint8Array(JPG)], "b.jpg", { type: "image/jpeg" }));
  return f;
}

async function aktif(rm: string) {
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ($1,$2,'081200000001') ON CONFLICT DO NOTHING", [rm, `Pasien ${rm}`]);
  const tab = await import("@/lib/services/tabungan");
  const e = await app.daftarApp(pasien(rm), {
    kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht: tab.addDays(hariIni, -70), no_hp: "081200000001",
    persetujuan_disetujui: true, versi_persetujuan: "v1", jenis_rencana: "minimum",
  }, null);
  const pid = Number(e.id_pendaftaran);
  await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
  const dp = (await db.query("SELECT nomor FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [pid])).rows[0].nomor as string;
  await db.query("UPDATE instruksi_pembayaran SET nama_bank = 'BSI', nomor_rekening = '7798998988', nama_rekening = 'PT Uji' WHERE id = (SELECT min(i.id) FROM instruksi_pembayaran i JOIN kanal_pembayaran k ON k.id = i.kanal_id WHERE k.kode = 'transfer_bank_manual')");
  return { pid, dp };
}

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('a@x','A','keuangan','x') RETURNING id")).rows[0].id);
  app = await import("@/lib/services/app");
  klaim = await import("@/lib/services/klaim");
  hariIni = (await db.query("SELECT today_jkt()::text AS d")).rows[0].d;
}, 30_000);
afterAll(async () => {
  await db.end();
});

describe("3.1 admin session audience", () => {
  it("a patient token is not an admin session, and an admin session is not a patient token", async () => {
    process.env.SESSION_SECRET ||= "x".repeat(40);
    const { verifySession, signSession } = await import("@/lib/session");
    const { buatTokenPasien, verifikasiTokenPasien } = await import("@/lib/pasien-token");
    expect(await verifySession(await buatTokenPasien("7"))).toBeNull(); // numeric RM equal to an admin id
    const sesi = await signSession(7);
    expect(await verifySession(sesi)).toBe(7);
    expect(await verifikasiTokenPasien(sesi)).toBeNull();
  });
});

describe("3.3 selesai with a pending claim", () => {
  it("is refused while a proof waits, and allowed after it is rejected", async () => {
    const { pid, dp } = await aktif("RM-S1");
    const k = await klaim.ajukanKlaim(pasien("RM-S1"), formApp(dp), null);
    const e = await galat(db.query("SELECT tandai_selesai($1,$2)", [pid, admin]));
    expect(e).toMatchObject({ status: 409, code: "KLAIM_MENUNGGU" });
    await db.query("SELECT tolak_klaim((SELECT id FROM klaim_pembayaran WHERE nomor = $1),'uji',$2)", [k.id_klaim, admin]);
    await db.query("SELECT tandai_selesai($1,$2)", [pid, admin]);
    expect((await db.query("SELECT status_pendaftaran FROM pendaftaran WHERE id = $1", [pid])).rows[0].status_pendaftaran).toBe("selesai");
  });
});

describe("3.10 idempotency key", () => {
  it("returns the first claim for the same request and 409 for a different one", async () => {
    const { dp } = await aktif("RM-I1");
    const a = await klaim.ajukanKlaim(pasien("RM-I1"), formApp(dp), "kunci-uji-0001");
    const b = await klaim.ajukanKlaim(pasien("RM-I1"), formApp(dp), "kunci-uji-0001");
    expect(b.id_klaim).toBe(a.id_klaim);
    const e = await galat(klaim.ajukanKlaim(pasien("RM-I1"), formApp(dp, { nama_pengirim: "Orang Lain" }), "kunci-uji-0001"));
    expect(e).toMatchObject({ status: 409, code: "KUNCI_BERBEDA" });
  });

  it("a replay is answered even after the registration left aktif", async () => {
    const { pid, dp } = await aktif("RM-I2");
    const a = await klaim.ajukanKlaim(pasien("RM-I2"), formApp(dp), "kunci-uji-0002");
    await db.query("UPDATE klaim_pembayaran SET status = 'ditolak', alasan_penolakan = 'x' WHERE nomor = $1", [a.id_klaim]);
    await db.query("SELECT tandai_selesai($1,$2)", [pid, admin]);
    expect((await klaim.ajukanKlaim(pasien("RM-I2"), formApp(dp), "kunci-uji-0002")).id_klaim).toBe(a.id_klaim);
  });
});

describe("phase 4 patient cancels a pending proof", () => {
  it("owner cancels, another patient cannot, a new proof is accepted, the status is no longer waiting", async () => {
    const { dp } = await aktif("RM-C1");
    await aktif("RM-C2");
    const a = await klaim.ajukanKlaim(pasien("RM-C1"), formApp(dp), null);
    expect(await galat(klaim.batalkanKlaim(pasien("RM-C2"), a.id_klaim))).toMatchObject({ status: 404 });
    const b = await klaim.batalkanKlaim(pasien("RM-C1"), a.id_klaim);
    expect(b.status_klaim).toBe("dibatalkan");
    expect((await app.tagihanDetail(pasien("RM-C1"), dp)).pembayaran).toMatchObject({ status: "belum_dibayar", dapat_dibayar: true, klaim_terakhir: null });
    expect(await klaim.ajukanKlaim(pasien("RM-C1"), formApp(dp, { nama_pengirim: "Rina Baru" }), null)).toMatchObject({ status_klaim: "menunggu_konfirmasi" });
    expect(await galat(klaim.batalkanKlaim(pasien("RM-C1"), a.id_klaim))).toMatchObject({ status: 409, code: "KLAIM_TIDAK_VALID" });
  });

  it("a cancelled claim is not counted by the upload limit and is hidden from the default list", async () => {
    const { dp } = await aktif("RM-C3");
    for (let i = 0; i < 5; i++) {
      const k = await klaim.ajukanKlaim(pasien("RM-C3"), formApp(dp, { nama_pengirim: `Rina ${i}` }), null);
      await klaim.batalkanKlaim(pasien("RM-C3"), k.id_klaim);
    }
    await klaim.ajukanKlaim(pasien("RM-C3"), formApp(dp), null); // the 6th within the hour still works
    const daftar = await klaim.daftarKlaim(pasien("RM-C3"), new globalThis.URL("http://x/payment-claims"), { limit: 20, offset: 0 });
    expect(daftar.map((k) => k.status_klaim)).toEqual(["menunggu_konfirmasi"]);
  });
});

describe("3.9 deleted patient", () => {
  it("/api/v1 answers 403 PASIEN_DIHAPUS, not 401", async () => {
    await aktif("RM-D1");
    await db.query("UPDATE pasien SET dihapus_pada = now() WHERE no_rm = 'RM-D1'");
    const { buatTokenPasien } = await import("@/lib/pasien-token");
    const { GET } = await import("@/app/api/v1/bills/route");
    const r = await GET(new Request("http://x/api/v1/bills", { headers: { authorization: `Bearer ${await buatTokenPasien("RM-D1")}` } }), {});
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("PASIEN_DIHAPUS");
  });
});

describe("3.13 / 3.15 switches", () => {
  it("/api/integrasi/setoran is 404 unless TABULIN_GATEWAY_AKTIF=1", async () => {
    delete process.env.TABULIN_GATEWAY_AKTIF;
    const { POST } = await import("@/app/api/integrasi/setoran/route");
    const r = await POST(new Request("http://x/api/integrasi/setoran", { method: "POST", body: "{}" }));
    expect(r.status).toBe(404);
  });

  it("with fitur_klaim_aktif = 0 the transfer method has no proof form and old claims do not drive the status", async () => {
    const { dp } = await aktif("RM-F1");
    await klaim.ajukanKlaim(pasien("RM-F1"), formApp(dp), null);
    await db.query("UPDATE konfigurasi SET nilai = to_jsonb(0) WHERE kunci = 'fitur_klaim_aktif'");
    try {
      const b = await app.tagihanDetail(pasien("RM-F1"), dp);
      expect(b.pembayaran.metode.find((m) => m.kode === "transfer_bank_manual")?.bukti).toBeNull();
      expect(b.pembayaran.status).toBe("belum_dibayar");
    } finally {
      await db.query("UPDATE konfigurasi SET nilai = to_jsonb(1) WHERE kunci = 'fitur_klaim_aktif'");
    }
  });
});
