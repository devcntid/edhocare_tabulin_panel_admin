import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;

let db: Client, admin: number;
const galat = async (p: Promise<unknown>) => p.then(() => null, async (e) => (await import("@/lib/api")).toApiError(e));

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  admin = Number((await db.query("INSERT INTO pengguna_admin (email,nama,peran,password_hash) VALUES ('p@x','P','admin_program','x') RETURNING id")).rows[0].id);
});

afterAll(async () => {
  await db.end();
});

describe("patients added from the panel", () => {
  it("creates a patient with an audit row and refuses a duplicate No. RM", async () => {
    const { buatPasien } = await import("@/lib/services/pasien");
    expect(await buatPasien({ no_rm: " RM-777 ", nama: "Ibu Uji", no_hp: "081234567890" }, admin)).toEqual({ no_rm: "RM-777", nama: "Ibu Uji", no_hp: "081234567890" });
    expect((await db.query("SELECT nama FROM pasien WHERE no_rm = 'RM-777'")).rows[0].nama).toBe("Ibu Uji");
    expect((await db.query("SELECT count(*)::int AS n FROM audit_log WHERE aksi = 'buat' AND entitas = 'pasien'")).rows[0].n).toBe(1);
    expect(await galat(buatPasien({ no_rm: "RM-777", nama: "Lain", no_hp: "081234567891" }, admin))).toMatchObject({ status: 409, fields: { no_rm: expect.any(String) } });
  });

  it("accepts a missing phone, normalises a typed one, and refuses a deactivated No. RM", async () => {
    const { buatPasien } = await import("@/lib/services/pasien");
    expect(await buatPasien({ no_rm: "RM-778", nama: "Tanpa HP" }, admin)).toEqual({ no_rm: "RM-778", nama: "Tanpa HP", no_hp: null });
    expect((await buatPasien({ no_rm: "RM-779", nama: "Pakai 62", no_hp: "+62 812-3456-7890" }, admin)).no_hp).toBe("081234567890");
    await db.query("UPDATE pasien SET dihapus_pada = now() WHERE no_rm = 'RM-778'");
    expect(await galat(buatPasien({ no_rm: "RM-778", nama: "Lagi" }, admin))).toMatchObject({ status: 409, code: "PASIEN_DIHAPUS" });
  });

  it("validates the body", async () => {
    const { buatPasien } = await import("@/lib/services/pasien");
    expect(await galat(buatPasien({ no_rm: "", nama: "", no_hp: "12" }, admin))).toMatchObject({ status: 422, fields: { no_rm: expect.any(String), nama: expect.any(String), no_hp: expect.any(String) } });
  });
});

describe("registration form total preview", () => {
  it("offers the same total that saving the registration stores (explicit package tariff wins over cara + kelas)", async () => {
    const { opsiForm, siapkan, today } = await import("@/lib/services/pendaftaran");
    const { addDays } = await import("@/lib/services/tabungan");
    const { persetujuanAktif } = await import("@/lib/services/persetujuan");
    const o = await opsiForm();
    const faskes = o.faskes[0].id;
    const cara = (await db.query("SELECT id, nama FROM opsi_cara_persalinan WHERE aktif ORDER BY id LIMIT 1")).rows[0];
    const kelas = (await db.query("SELECT id, nama FROM opsi_kelas_kamar WHERE aktif ORDER BY id LIMIT 1")).rows[0];
    await db.query("INSERT INTO harga_paket (faskes_id, cara_id, kelas_id, harga) VALUES ($1,$2,$3,20000000) ON CONFLICT (faskes_id, cara_id, kelas_id) DO UPDATE SET harga = 20000000", [faskes, cara.id, kelas.id]);
    await db.query("INSERT INTO pasien (no_rm, nama, no_hp) VALUES ('RM-T1','T','081200000001')");
    const baru = await opsiForm();
    const siap = await siapkan({ no_rm: "RM-T1", faskes_id: faskes, cara_persalinan: cara.nama, kelas_kamar: kelas.nama, jenis_rencana: "minimum", persetujuan_disetujui: true, versi_persetujuan: (await persetujuanAktif()).versi, hpht: addDays(await today(), -70) });
    expect(baru.tarif[`${cara.nama}|${kelas.nama}`][faskes]).toBe(20_000_000);
    expect(baru.tarif[`${cara.nama}|${kelas.nama}`][faskes]).toBe(Number(siap.pk.tarif_total));
  });
});
