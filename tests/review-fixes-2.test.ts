// Review fixes round 2 (migration 0029): idempotency replay races, consent lock, one phone normaliser, patient audit/race, consent source backfill.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hpValid, normalisasiHp } from "@/lib/telepon";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

type Pend = typeof import("@/lib/services/pendaftaran");
type App = typeof import("@/lib/services/app");
let pend: Pend, app: App, db: Client, admin: number, hpht: string, fid: number;
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));
const form = (o: Record<string, unknown> = {}) => ({
  no_rm: "RM-A", nama: "Siti Aminah", no_hp: "081234567890", faskes_id: fid, cara_persalinan: "Partus Normal", kelas_kamar: "Kelas 1",
  jenis_rencana: "disarankan", hpht, persetujuan_disetujui: true, versi_persetujuan: "v1", ...o,
});
const buat = async (o: Record<string, unknown> = {}) => pend.buat(pend.buatSchema.parse(form(o)), admin);
const daftar = (rm: string, no_hp = "081200000001", kunci: string | null = null, nama = `Pasien ${rm}`) => app.daftarApp({ no_rm: rm, nama, no_hp: null }, {
  kode_faskes: "BDG", kode_cara_persalinan: "partus_normal", kode_kelas_kamar: "kelas_1", hpht, no_hp,
  persetujuan_disetujui: true, versi_persetujuan: "v1", jenis_rencana: "minimum",
}, kunci);

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('a@x','A','super_admin','x') RETURNING id")).rows[0].id);
  pend = await import("@/lib/services/pendaftaran");
  app = await import("@/lib/services/app");
  const tab = await import("@/lib/services/tabungan");
  hpht = tab.addDays((await db.query("SELECT today_jkt()::text AS d")).rows[0].d, -70);
  fid = Number((await db.query("SELECT id FROM faskes WHERE kode = 'BDG'")).rows[0].id);
}, 30_000);
afterAll(async () => { await db.end(); });

describe("one phone normaliser", () => {
  it("applies the same rules everywhere", () => {
    expect(normalisasiHp("00812345678")).toBe("0812345678");
    expect(normalisasiHp("+62 812-3456-7890")).toBe("081234567890");
    expect(normalisasiHp("6208123456789")).toBe("08123456789");
    expect(normalisasiHp("8123456789")).toBe("08123456789");
    expect(normalisasiHp("abc")).toBe("");
    expect(hpValid("00812345678")).toBe("0812345678");
    expect(hpValid("0812345")).toBeNull();
    expect(hpValid("08123456789012")).toBeNull();
    expect(pend.normalHp("00812345678")).toBe("0812345678");
  });

  it("E-04 normalises before validating and both paths store the patient's phone on the registration", async () => {
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-P1','Satu',NULL), ('RM-P2','Dua','081111111111')");
    const e1 = await daftar("RM-P1", "00812345678");
    expect((await db.query("SELECT no_hp FROM pasien WHERE no_rm = 'RM-P1'")).rows[0].no_hp).toBe("0812345678");
    expect((await db.query("SELECT no_hp FROM pendaftaran WHERE id = $1", [e1.id_pendaftaran])).rows[0].no_hp).toBe("0812345678");
    // stored phone wins over the typed one, and the registration follows the stored number
    const e2 = await daftar("RM-P2", "082222222222");
    expect((await db.query("SELECT no_hp FROM pendaftaran WHERE id = $1", [e2.id_pendaftaran])).rows[0].no_hp).toBe("081111111111");
    expect(await galat(daftar("RM-P3", "0812345"))).toMatchObject({ status: 422 });
  });
});

describe("idempotency replay races", () => {
  it("E-04: two concurrent requests with the same key return the same registration", async () => {
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-K1','Kunci','081200000009')");
    const [a, b] = await Promise.all([daftar("RM-K1", "081200000009", "kunci-race-0001"), daftar("RM-K1", "081200000009", "kunci-race-0001")]);
    expect(b.id_pendaftaran).toBe(a.id_pendaftaran);
    expect((await db.query("SELECT count(*)::int AS n FROM pendaftaran WHERE no_rm = 'RM-K1'")).rows[0].n).toBe(1);
    // a different key still gets PENDAFTARAN_SUDAH_ADA
    expect(await galat(daftar("RM-K1", "081200000009", "kunci-race-0002"))).toMatchObject({ status: 409, code: "PENDAFTARAN_SUDAH_ADA" });
  });

  it("ajukan_klaim: a request that waited for the registration lock returns the first claim", async () => {
    const e = await daftar("RM-C1");
    await db.query("SELECT setujui_pendaftaran($1,$2)", [e.id_pendaftaran, admin]);
    const tg = Number((await db.query("SELECT id FROM tagihan WHERE pendaftaran_id = $1 AND jenis = 'dp'", [e.id_pendaftaran])).rows[0].id);
    const args = [tg, "RM-C1", "aplikasi", null, null, "2026-01-01", null, "Pengirim", null, "b.png", "image/png", Buffer.from([1, 2, 3]), "kunci-klaim-race", null];
    const sql = "SELECT (ajukan_klaim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)).nomor AS nomor";
    const a = new Client({ connectionString: URL });
    const b = new Client({ connectionString: URL });
    await a.connect(); await b.connect();
    try {
      await a.query("BEGIN");
      const nomorA = (await a.query(sql, args)).rows[0].nomor;
      const pb = b.query(sql, args); // blocks on kunci_pendaftaran until A commits
      await new Promise((r) => setTimeout(r, 300));
      await a.query("COMMIT");
      expect((await pb).rows[0].nomor).toBe(nomorA);
    } finally { await a.end(); await b.end(); }
    expect((await db.query("SELECT count(*)::int AS n FROM klaim_pembayaran WHERE pendaftaran_id = $1", [e.id_pendaftaran])).rows[0].n).toBe(1);
  });
});

describe("patient creation", () => {
  it("pastikanPasien writes an audit row for a new patient only", async () => {
    const { pastikanPasien } = await import("@/lib/services/pasien");
    expect(await pastikanPasien("RM-N1", { nama: "Baru", no_hp: null })).toEqual({ dibuat: true });
    await pastikanPasien("RM-N1", { nama: "Baru", no_hp: null });
    const r = (await db.query("SELECT pengguna_id, sesudah FROM audit_log WHERE aksi = 'buat' AND entitas = 'pasien' AND sesudah->>'no_rm' = 'RM-N1'")).rows;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ pengguna_id: null, sesudah: { no_rm: "RM-N1", sumber: "aplikasi" } });
  });

  it("admin sisip: a patient created in parallel keeps its stored name and gets the typed phone when it has none", async () => {
    const { pool } = await import("@/lib/db");
    const siap = await pend.siapkan(pend.buatSchema.parse(form({ no_rm: "RM-R1", nama: "Nama Ketik", no_hp: "081299990000" })));
    expect(siap.pasien.baru).toBe(true);
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-R1','Nama Portal',NULL)");
    const c = await pool.connect();
    let id: number;
    try { await c.query("BEGIN"); id = await pend.sisip(c, siap, admin); await c.query("COMMIT"); } finally { c.release(); }
    expect((await db.query("SELECT nama, no_hp FROM pasien WHERE no_rm = 'RM-R1'")).rows[0]).toEqual({ nama: "Nama Portal", no_hp: "081299990000" });
    expect((await db.query("SELECT nama, no_hp FROM pendaftaran WHERE id = $1", [id])).rows[0]).toEqual({ nama: "Nama Portal", no_hp: "081299990000" });
  });

  it("admin sisip: a parallel patient with a stored phone keeps it, and a deactivated one is refused", async () => {
    const { pool } = await import("@/lib/db");
    const s1 = await pend.siapkan(pend.buatSchema.parse(form({ no_rm: "RM-R2", no_hp: "081299990001" })));
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-R2','Portal Dua','081300000000')");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const id = await pend.sisip(c, s1, admin);
      await c.query("COMMIT");
      expect((await db.query("SELECT no_hp FROM pendaftaran WHERE id = $1", [id])).rows[0].no_hp).toBe("081300000000");
    } finally { c.release(); }
    const s2 = await pend.siapkan(pend.buatSchema.parse(form({ no_rm: "RM-R3" })));
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp,dihapus_pada) VALUES ('RM-R3','Hapus',NULL, now())");
    const c2 = await pool.connect();
    try {
      await c2.query("BEGIN");
      expect(await galat(pend.sisip(c2, s2, admin))).toMatchObject({ status: 409, code: "PASIEN_DIHAPUS" });
      await c2.query("ROLLBACK");
    } finally { c2.release(); }
    expect((await db.query("SELECT count(*)::int AS n FROM pendaftaran WHERE no_rm = 'RM-R3'")).rows[0].n).toBe(0);
  });
});

describe("migration 0029 consent source backfill", () => {
  it("re-labels rows with an admin 'buat' audit row as admin and leaves app rows alone", async () => {
    const admId = (await buat({ no_rm: "RM-M1", nama: "Admin Row" })).id;
    const appId = Number((await daftar("RM-M2")).id_pendaftaran);
    // Put the admin row back into the 0028 state: backfilled as 'app'. The CHECK needs both columns changed in one statement.
    await db.query("UPDATE pendaftaran SET persetujuan_sumber = 'app', persetujuan_admin_id = NULL WHERE id = $1", [admId]);
    const sql = readFileSync(join(process.cwd(), "db", "migrations", "0029_klaim_kunci_dan_sumber_persetujuan.sql"), "utf8");
    await db.query(sql); // idempotent: CREATE OR REPLACE + UPDATE
    expect((await db.query("SELECT persetujuan_sumber, persetujuan_admin_id FROM pendaftaran WHERE id = $1", [admId])).rows[0]).toEqual({ persetujuan_sumber: "admin", persetujuan_admin_id: admin });
    expect((await db.query("SELECT persetujuan_sumber, persetujuan_admin_id FROM pendaftaran WHERE id = $1", [appId])).rows[0]).toEqual({ persetujuan_sumber: "app", persetujuan_admin_id: null });
  });
});

// Last: saving consent bumps the version to v2, which would stale the v1 forms above.
describe("consent version lock", () => {
  it("a consent save waits for an open registration transaction and cannot commit under it", async () => {
    const { pool } = await import("@/lib/db");
    const setuju = await import("@/lib/services/persetujuan");
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp) VALUES ('RM-L1','Lock','081200000010')");
    const siap = await pend.siapkan(pend.buatSchema.parse(form({ no_rm: "RM-L1" })));
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await pend.sisip(c, siap, admin);
      let selesai = false;
      const simpan = setuju.ubahPersetujuan({ paragraf: ["Teks baru."], catatan: "uji kunci" }, admin).then(() => { selesai = true; });
      await new Promise((r) => setTimeout(r, 400));
      expect(selesai).toBe(false);
      await c.query("COMMIT");
      await simpan;
      expect(selesai).toBe(true);
    } finally { c.release(); }
    expect((await db.query("SELECT persetujuan_versi FROM pendaftaran WHERE no_rm = 'RM-L1'")).rows[0].persetujuan_versi).toBe("v1");
  });
});
