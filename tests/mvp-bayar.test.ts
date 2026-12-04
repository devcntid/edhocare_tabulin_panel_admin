// MVP transfer + cash (exec plan tabulin-mvp-bayar-transfer-tunai, migration 0022): approval issues the DP, pembayaran builder,
// proof ownership / limits, admin Input bukti, Tandai lunas (D2), rekening edit, checkout switched off.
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
type Konf = typeof import("@/lib/services/konfirmasi");
let app: App, klaim: Klaim, konf: Konf, db: Client, admin: number, hariIni: string, besok: string;
const pasien = (no_rm: string) => ({ no_rm, nama: `Pasien ${no_rm}`, no_hp: "081200000001" });
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function formApp(id_tagihan: string, o: Record<string, string> = {}, file: Buffer | null = JPG) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ id_tagihan, kode_metode: "transfer_bank_manual", nama_pengirim: "Rina", tanggal_transfer: hariIni, ...o })) f.set(k, v);
  if (file) f.set("file_bukti", new File([new Uint8Array(file)], "b.jpg", { type: "image/jpeg" }));
  return f;
}

async function daftar(rm: string) {
  await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ($1,$2,'081200000001') ON CONFLICT DO NOTHING", [rm, `Pasien ${rm}`]);
  const tab = await import("@/lib/services/tabungan");
  const e = await app.daftarApp(pasien(rm), {
    kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht: tab.addDays(hariIni, -70), no_hp: "081200000001",
    persetujuan_disetujui: true, versi_persetujuan: "v1", jenis_rencana: "minimum",
  }, null);
  return Number(e.id_pendaftaran);
}
const dpDari = async (pid: number) => (await db.query("SELECT id, nomor, nominal, jatuh_tempo::text FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [pid])).rows[0] as { id: number; nomor: string; nominal: number; jatuh_tempo: string } | undefined;
const kanalId = async (kode: string) => Number((await db.query("SELECT id FROM kanal_pembayaran WHERE kode = $1", [kode])).rows[0].id);
const isiRekening = () => db.query("UPDATE instruksi_pembayaran SET nama_bank = 'Bank Syariah Indonesia', nomor_rekening = '7798998988', nama_rekening = 'PT Uji' WHERE id = (SELECT min(i.id) FROM instruksi_pembayaran i JOIN kanal_pembayaran k ON k.id = i.kanal_id WHERE k.kode = 'transfer_bank_manual')");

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
  konf = await import("@/lib/services/konfirmasi");
  hariIni = (await db.query("SELECT today_jkt()::text AS d")).rows[0].d;
  besok = (await import("@/lib/services/tabungan")).addDays(hariIni, 1);
}, 30_000);

afterAll(async () => {
  await db.end();
});

describe("approval issues the DP (D1, D11)", () => {
  it("menunggu_verifikasi -> aktif with a DP bill due approval + hari_tempo_dp, without a VA, and notifies", async () => {
    await db.query("UPDATE konfigurasi SET nilai = to_jsonb(5) WHERE kunci = 'hari_tempo_dp'");
    const pid = await daftar("RM-A");
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    const p = (await db.query("SELECT status_pendaftaran, no_va FROM pendaftaran WHERE id = $1", [pid])).rows[0];
    expect(p).toEqual({ status_pendaftaran: "aktif", no_va: null });
    const dp = (await dpDari(pid))!;
    expect(dp.jatuh_tempo).toBe((await import("@/lib/services/tabungan")).addDays(hariIni, 5));
    const kode = (await db.query("SELECT templat_kode FROM notifikasi WHERE pendaftaran_id = $1 ORDER BY id", [pid])).rows.map((r) => r.templat_kode);
    expect(kode).toEqual(["pendaftaran_disetujui", "tagihan_dp_terbit"]);
    expect((await db.query("SELECT tujuan_ref FROM notifikasi WHERE pendaftaran_id = $1 AND templat_kode = 'tagihan_dp_terbit'", [pid])).rows[0].tujuan_ref).toBe(dp.nomor);
    await db.query("UPDATE konfigurasi SET nilai = to_jsonb(7) WHERE kunci = 'hari_tempo_dp'");
  });

  it("VA and gateway methods are off; transfer and cash stay on", async () => {
    const { rows } = await db.query("SELECT kode FROM kanal_pembayaran WHERE aktif ORDER BY kode");
    expect(rows.map((r) => r.kode)).toEqual(["transfer_bank_manual", "tunai"]);
  });
});

describe("pembayaran builder (plan §3)", () => {
  let pid: number, dp: { id: number; nomor: string; nominal: number };
  beforeAll(async () => {
    pid = await daftar("RM-B");
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    dp = (await dpDari(pid))!;
  });

  it("empty rekening: transfer is left out, cash shows the bill number", async () => {
    const b = await app.tagihanDetail(pasien("RM-B"), dp.nomor);
    expect(b.pembayaran).toEqual({
      status: "belum_dibayar", dapat_dibayar: true, pesan_status: { nada: "info", teks: "Belum ada pembayaran untuk tagihan ini." },
      metode: [{ kode: "tunai", jenis: "tunai", nama: "Tunai di kasir RS", nominal: dp.nominal, detail: [{ label: "Nomor tagihan", nilai: dp.nomor, salin: true, utama: true }],
        catatan: "Tunjukkan nomor tagihan ini di kasir RS; status berubah setelah kasir mengonfirmasi.", langkah: [], tautan_bayar: null, bukti: null }],
      klaim_terakhir: null,
    });
  });

  it("transfer (once the rekening is filled) comes first in kanal order with the proof rules; same block on E-06 and enrollments/me", async () => {
    await isiRekening();
    const b = await app.tagihanDetail(pasien("RM-B"), dp.nomor);
    const transfer = b.pembayaran.metode.find((m) => m.kode === "transfer_bank_manual");
    expect(transfer).toEqual({
      kode: "transfer_bank_manual", jenis: "transfer", nama: "Transfer bank", nominal: dp.nominal,
      detail: [{ label: "Bank", nilai: "Bank Syariah Indonesia", salin: false }, { label: "No. rekening", nilai: "7798998988", salin: true }, { label: "a.n.", nilai: "PT Uji", salin: false }],
      catatan: "Transfer dari ATM, mobile banking, atau teller. Nominal tepat memudahkan tim keuangan mencocokkan mutasi.", langkah: [], tautan_bayar: null,
      bukti: { wajib: true, tipe: ["image/jpeg", "image/png"], maks_kb: 2048, isian: ["nama_pengirim", "tanggal_transfer"] },
    });
    const list = await app.tagihanList(pasien("RM-B"), new globalThis.URL("http://x/bills"), { limit: 20, offset: 0 });
    expect(list[0].pembayaran).toEqual(b.pembayaran);
    const me = await app.pendaftaranSaya(pasien("RM-B"));
    expect((me as { tagihan_aktif: { pembayaran: unknown } }).tagihan_aktif.pembayaran).toEqual(b.pembayaran);
    expect(me).toHaveProperty("jumlah_notifikasi_belum_dibaca");
    expect((await app.program()).metode_pembayaran.map((m) => m.kode)).toEqual(expect.arrayContaining(["transfer_bank_manual", "tunai"]));
  });

  it("turning the fixed VA kanal on shows it with no app change (backend-only switch)", async () => {
    await db.query("UPDATE pendaftaran SET no_va = '8800000000000077', nama_va = 'Pasien RM-B' WHERE id = $1", [pid]);
    await db.query("UPDATE kanal_pembayaran SET aktif = true WHERE kode = 'bca_va'");
    const va = (await app.tagihanDetail(pasien("RM-B"), dp.nomor)).pembayaran.metode.find((m) => m.jenis === "va");
    expect(va).toMatchObject({ kode: "bca_va", nama: "Virtual Account BCA", bukti: null, detail: expect.arrayContaining([{ label: "No. VA", nilai: "8800000000000077", salin: true, utama: true }]) });
    await db.query("UPDATE kanal_pembayaran SET aktif = false WHERE kode = 'bca_va'");
    expect((await app.tagihanDetail(pasien("RM-B"), dp.nomor)).pembayaran.metode.some((m) => m.jenis === "va")).toBe(false);
  });
});

describe("proofs: ownership, limits, admin input, Tandai lunas", () => {
  let pid: number, dp: { id: number; nomor: string; nominal: number }, pidLain: number, dpLain: { id: number; nomor: string; nominal: number };
  beforeAll(async () => {
    await isiRekening();
    pid = await daftar("RM-C");
    pidLain = await daftar("RM-D");
    for (const id of [pid, pidLain]) await db.query("SELECT setujui_pendaftaran($1,$2)", [id, admin]);
    dp = (await dpDari(pid))!;
    dpLain = (await dpDari(pidLain))!;
  });

  it("refuses another patient's bill (ownership checked in ajukan_klaim), also when called directly", async () => {
    expect(await galat(klaim.ajukanKlaim(pasien("RM-C"), formApp(dpLain.nomor), null))).toMatchObject({ status: 404, code: "TIDAK_DITEMUKAN" });
    await expect(db.query("SELECT ajukan_klaim($1,'RM-C','aplikasi','transfer_bank_manual',NULL,today_jkt(),NULL,'X',NULL,'b.jpg','image/jpeg','\\xffd8ff'::bytea,NULL,NULL)", [dpLain.id])).rejects.toThrow(/TIDAK_DITEMUKAN/);
    expect((await db.query("SELECT count(*)::int AS n FROM klaim_pembayaran WHERE tagihan_id = $1", [dpLain.id])).rows[0].n).toBe(0);
  });

  it("limits a patient to 5 app uploads per hour (counted in SQL)", async () => {
    for (let i = 0; i < 5; i++) {
      await db.query("INSERT INTO klaim_pembayaran (nomor, pendaftaran_id, tagihan_id, nominal_transfer, tanggal_transfer, nama_pengirim, nama_berkas, tipe_berkas, ukuran_berkas, isi_berkas, status, alasan_penolakan, sumber) VALUES ($1,$2,$3,1,today_jkt(),'X','b.jpg','image/jpeg',3,'\\xffd8ff','ditolak','uji','aplikasi')", [`KLM-RL${i}`, pidLain, dpLain.id]);
    }
    expect(await galat(klaim.ajukanKlaim(pasien("RM-D"), formApp(dpLain.nomor), null))).toMatchObject({ status: 429, code: "BATAS_UNGGAH" });
    await db.query("UPDATE klaim_pembayaran SET dikirim_pada = now() - interval '2 hours' WHERE nomor LIKE 'KLM-RL%'");
    expect(await klaim.ajukanKlaim(pasien("RM-D"), formApp(dpLain.nomor), null)).toMatchObject({ status_klaim: "menunggu_konfirmasi" });
  });

  it("admin Input bukti: kasir without a file is accepted, WhatsApp needs a photo, both land in the queue", async () => {
    const f = new FormData();
    f.set("sumber", "whatsapp"); f.set("tanggal_transfer", hariIni); f.set("nama_pengirim", "Rina");
    expect(await galat(klaim.inputBuktiAdmin(dp.id, f, admin))).toMatchObject({ status: 422, fields: { file_bukti: expect.any(String) } });
    const k = new FormData();
    k.set("sumber", "kasir"); k.set("tanggal_transfer", hariIni); k.set("catatan", "Kuitansi 0012");
    const r = await klaim.inputBuktiAdmin(dp.id, k, admin);
    expect(r.status).toBe("menunggu_konfirmasi");
    const row = (await db.query("SELECT sumber, kode_metode, catatan, isi_berkas, dibuat_oleh FROM klaim_pembayaran WHERE id = $1", [r.id])).rows[0];
    expect(row).toMatchObject({ sumber: "kasir", kode_metode: "tunai", catatan: "Kuitansi 0012", isi_berkas: null, dibuat_oleh: admin });
    await expect(db.query("UPDATE klaim_pembayaran SET sumber = 'whatsapp' WHERE id = $1", [r.id])).rejects.toThrow(/klaim_berkas_wajib/);
    const q = await konf.antreanBukti({});
    expect(q.rows.map((x) => x.nomor_tagihan)).toEqual(expect.arrayContaining([dp.nomor, dpLain.nomor]));
    expect((await app.tagihanDetail(pasien("RM-C"), dp.nomor)).pembayaran).toMatchObject({ status: "menunggu_konfirmasi", dapat_dibayar: false });
  });

  it("Tandai lunas: tomorrow is refused, today is accepted and settles the pending proof, then the bill is lunas", async () => {
    const transfer = await kanalId("transfer_bank_manual");
    expect(await galat(konf.tandaiLunas(dp.id, { kanal_id: transfer, tanggal_bayar: besok }, admin))).toMatchObject({ code: "TANGGAL_TIDAK_VALID" });
    const t = await konf.tandaiLunas(dp.id, { kanal_id: await kanalId("tunai"), tanggal_bayar: hariIni }, admin);
    expect(Number(t.nominal_transaksi)).toBe(Number(dp.nominal));
    expect((await db.query("SELECT status, diputuskan_oleh FROM klaim_pembayaran WHERE tagihan_id = $1", [dp.id])).rows[0]).toEqual({ status: "dikonfirmasi", diputuskan_oleh: admin });
    expect((await db.query("SELECT count(*)::int AS n FROM notifikasi WHERE pendaftaran_id = $1 AND templat_kode = 'tagihan_lunas' AND tujuan_ref = $2", [pid, dp.nomor])).rows[0].n).toBe(1);
    const b = (await app.tagihanDetail(pasien("RM-C"), dp.nomor)).pembayaran;
    expect(b).toMatchObject({ status: "lunas", dapat_dibayar: false, pesan_status: { nada: "sukses", teks: expect.stringMatching(/^Lunas\. Dikonfirmasi tim keuangan .*, bayar tunai di kasir\.$/) } });
    expect(await galat(konf.tandaiLunas(dp.id, { kanal_id: transfer, tanggal_bayar: hariIni }, admin))).toMatchObject({ code: "TAGIHAN_SUDAH_LUNAS" });
  });
});

describe("rekening tujuan and checkout switch", () => {
  it("edits the rekening with a required catatan and keeps the history in audit_log", async () => {
    expect(await galat(konf.ubahRekening({ nama_bank: "BSI", nomor_rekening: "12ab", nama_rekening: "RS" }, admin))).toMatchObject({ status: 422, fields: { nomor_rekening: expect.any(String), catatan: expect.any(String) } });
    await konf.ubahRekening({ nama_bank: "BSI", nomor_rekening: "1122334455", nama_rekening: "RS Edelweiss", catatan: "Rekening baru dari keuangan" }, admin);
    const r = await konf.rekeningTujuan();
    expect(r.rekening).toMatchObject({ nama_bank: "BSI", nomor_rekening: "1122334455", nama_rekening: "RS Edelweiss" });
    expect(r.riwayat[0]).toMatchObject({ sebelum: { nomor_rekening: "7798998988" }, sesudah: { nomor_rekening: "1122334455", catatan: "Rekening baru dari keuangan" } });
  });

  it("gateway checkout is off unless TABULIN_GATEWAY_AKTIF=1", async () => {
    const gw = await import("@/lib/services/gateway");
    const lama = process.env.TABULIN_GATEWAY_AKTIF;
    delete process.env.TABULIN_GATEWAY_AKTIF;
    expect(gw.gatewayAktif()).toBe(false);
    const { POST } = await import("@/app/api/v1/bills/[id]/checkout/route");
    const token = await (await import("@/lib/pasien-token")).buatTokenPasien("RM-C");
    const res = await POST(new Request("http://x/api/v1/bills/INV-0001-01/checkout", { method: "POST", headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({ id: "INV-0001-01" }) });
    expect(res.status).toBe(410);
    expect((await res.json()).error.code).toBe("FITUR_TIDAK_AKTIF");
    process.env.TABULIN_GATEWAY_AKTIF = "1";
    expect(gw.gatewayAktif()).toBe(true);
    if (lama === undefined) delete process.env.TABULIN_GATEWAY_AKTIF; else process.env.TABULIN_GATEWAY_AKTIF = lama;
  });
});

describe("review fixes 2026-12-03: upload cap, audit, cash notice, origin, proof caching", () => {
  it("bacaFormBukti refuses an oversized body by Content-Length and while streaming (no Content-Length)", async () => {
    const { bacaFormBukti } = await import("@/lib/services/berkas");
    const besar = new Uint8Array(2 * 1024 * 1024 + 70 * 1024);
    const byLen = new Request("http://x/u", { method: "POST", headers: { "content-length": String(besar.byteLength), "content-type": "multipart/form-data; boundary=x" }, body: besar });
    expect(await galat(bacaFormBukti(byLen))).toMatchObject({ status: 413, code: "BERKAS_TERLALU_BESAR" });
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(64 * 1024));
        c.close();
      },
    });
    const chunked = new Request("http://x/u", { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body: stream, duplex: "half" } as RequestInit);
    expect(await galat(bacaFormBukti(chunked))).toMatchObject({ status: 413, code: "BERKAS_TERLALU_BESAR" });
    const ok = new Request("http://x/u", { method: "POST", body: formApp("INV-X") });
    expect((await bacaFormBukti(ok)).get("id_tagihan")).toBe("INV-X");
  });

  it("claim audit rows carry no image bytes; a cash entry sends no 'proof received' notice", async () => {
    const pid = await daftar("RM-F");
    await db.query("SELECT setujui_pendaftaran($1,$2)", [pid, admin]);
    const dp = (await dpDari(pid))!;
    const k = new FormData();
    k.set("sumber", "kasir"); k.set("tanggal_transfer", hariIni); k.set("catatan", "Kuitansi 0099");
    const r = await klaim.inputBuktiAdmin(dp.id, k, admin);
    const n = (await db.query("SELECT count(*)::int AS n FROM notifikasi WHERE pendaftaran_id = $1 AND templat_kode = 'pembayaran_diproses'", [pid])).rows[0].n;
    expect(n).toBe(0);
    await db.query("SELECT tolak_klaim($1,'uji',$2)", [r.id, admin]);
    await klaim.ajukanKlaim(pasien("RM-F"), formApp(dp.nomor), null);
    const ids = (await db.query("SELECT id FROM klaim_pembayaran WHERE tagihan_id = $1", [dp.id])).rows.map((x) => Number(x.id));
    const audit = (await db.query("SELECT sesudah FROM audit_log WHERE entitas = 'klaim_pembayaran' AND entitas_id = ANY($1::bigint[])", [ids])).rows;
    expect(audit.length).toBeGreaterThanOrEqual(3);
    for (const a of audit) expect(a.sesudah).not.toHaveProperty("isi_berkas");
    expect(audit.some((a) => a.sesudah.ukuran_berkas === JPG.length)).toBe(true);
    expect((await db.query("SELECT count(*)::int AS n FROM notifikasi WHERE pendaftaran_id = $1 AND templat_kode = 'pembayaran_diproses'", [pid])).rows[0].n).toBe(1);
  });

  it("hostDari: opaque or malformed Origin gives null (403 path), a real origin gives its host", async () => {
    const { hostDari } = await import("@/lib/api");
    expect(hostDari("null")).toBeNull();
    expect(hostDari("::bad")).toBeNull();
    expect(hostDari("http://localhost:3100")).toBe("localhost:3100");
  });
});
