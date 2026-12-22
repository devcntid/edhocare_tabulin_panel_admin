import type { PoolClient } from "pg";
import { z } from "zod";
import { pool } from "@/lib/db";
import { PAGE_SIZE, PER_HALAMAN, perValid } from "@/lib/paging";
import { ApiError } from "@/lib/api";
import { HP_VALID, normalisasiHp } from "@/lib/telepon";
import { fmtTgl } from "@/lib/format";
import { daftarMaster, daftarTarifPaket, paketUntuk, tarifPaket } from "@/lib/services/master";
import { persetujuanAktif } from "@/lib/services/persetujuan";
import { badgeInfo, daysBetween, hitungPaket, nextPeriode, nominalTagihan, periodeDefault, periodeOf, periodsAfter, tagihanLite, type PaketInfo, type Rencana, type TagihanLite } from "@/lib/services/tabungan";

export const STATUS = ["menunggu_verifikasi", "va_disiapkan", "aktif", "selesai", "ditolak", "kedaluwarsa"] as const;
export { PAGE_SIZE, PER_HALAMAN, perValid };
/** Row cap of one export file. */
export const EKSPOR_MAKS = 10_000;

export type Ringkas = {
  id: number; nomor: string; nama: string; no_rm: string; no_hp: string; status_pendaftaran: (typeof STATUS)[number];
  faskes: string; kelas_kamar: string; cara_persalinan: string; saldo: number; progres_ke_50: number; dibuat_pada: string;
};

export async function daftar(opts: { q?: string; status?: string; page?: number; per?: number; semua?: boolean }) {
  const page = Math.max(1, opts.page ?? 1);
  const per = perValid(opts.per);
  const limit = opts.semua ? EKSPOR_MAKS : per;
  const offset = opts.semua ? 0 : (page - 1) * per;
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.q?.trim()) {
    args.push(`%${opts.q.trim().replace(/[\\%_]/g, "\\$&")}%`);
    where.push(`(v.nama ILIKE $${args.length} OR v.nomor ILIKE $${args.length} OR v.no_rm ILIKE $${args.length} OR v.no_hp ILIKE $${args.length})`);
  }
  if (opts.status && (STATUS as readonly string[]).includes(opts.status)) {
    args.push(opts.status);
    where.push(`v.status_pendaftaran = $${args.length}`);
  }
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  const from = `FROM v_pendaftaran_ringkas v JOIN faskes f ON f.id = v.faskes_id JOIN paket k ON k.id = v.paket_id ${w}`;
  const total = (await pool.query(`SELECT count(*)::int AS n ${from}`, args)).rows[0].n as number;
  const { rows } = await pool.query(
    `SELECT v.id, v.nomor, v.nama, v.no_rm, v.no_hp, v.status_pendaftaran, f.nama AS faskes, k.kelas_kamar, k.cara_persalinan,
            v.saldo, v.progres_ke_50, v.dibuat_pada ${from} ORDER BY v.id DESC LIMIT ${limit} OFFSET ${offset}`,
    args,
  );
  return { rows: rows as Ringkas[], total, page, per, pages: Math.max(1, Math.ceil(total / per)) };
}

export async function konfig(): Promise<{ hari: number; toleransi: number; batasUsia: number; dpPersen: number; targetPersen: number; milestoneMinggu: number; hplMinggu: number; klaimAktif: boolean }> {
  const { rows } = await pool.query("SELECT kunci, nilai FROM konfigurasi");
  const m = Object.fromEntries(rows.map((r) => [r.kunci, Number(r.nilai)]));
  return { hari: m.hari_jatuh_tempo ?? 10, toleransi: m.toleransi_hari ?? 3, batasUsia: m.batas_usia_kehamilan_hari ?? 294, dpPersen: m.dp_persen ?? 20, targetPersen: m.target_persen ?? 50, milestoneMinggu: m.milestone_minggu ?? 28, hplMinggu: m.hpl_minggu ?? 40, klaimAktif: m.fitur_klaim_aktif === 1 };
}

export async function today(): Promise<string> {
  return (await pool.query("SELECT today_jkt()::text AS d")).rows[0].d;
}

export type JadwalBaris = {
  urutan: number; periode: string; jatuh_tempo: string; nominal: number; tagihan_id: number | null;
  nomor_tagihan: string | null; status_tampil: "belum_terbit" | "belum_dibayar" | "lunas" | "lewat_jatuh_tempo";
};
export type Bill = { pendaftaran_id: number; total: number; terbayar: number; sisa: number; jumlah_cicilan: number | null; cicilan_lunas: number };

// jumlah_cicilan / v_jadwal_cicilan below are LEGACY (fixed installments are no longer created). Kept for old rows; do not extend.
export async function detail(id: number) {
  const { rows } = await pool.query(
    `SELECT v.*, pd.jumlah_cicilan, f.nama AS faskes, k.kelas_kamar, k.cara_persalinan, k.tier
     FROM v_pendaftaran_ringkas v JOIN pendaftaran_aktif pd ON pd.id = v.id
     JOIN faskes f ON f.id = v.faskes_id JOIN paket k ON k.id = v.paket_id WHERE v.id = $1`, [id]);
  const p = rows[0];
  if (!p) throw new ApiError(404, "TIDAK_DITEMUKAN", "Pendaftaran tidak ditemukan.");
  const [tagihan, transaksi, notifikasi, audit, cfg, hariIni, jadwal, bill] = await Promise.all([
    pool.query("SELECT v.*, EXISTS (SELECT 1 FROM pembayaran_gateway pg WHERE pg.tagihan_id = v.id AND pg.status = 'menunggu') AS menunggu_gateway FROM v_tagihan_status v WHERE v.pendaftaran_id = $1 ORDER BY v.periode, v.id", [id]),
    pool.query("SELECT t.*, a.nama AS admin_nama, b.nama_berkas AS nama_bukti FROM transaksi t LEFT JOIN pengguna_admin a ON a.id = t.dikonfirmasi_oleh LEFT JOIN bukti_setoran b ON b.transaksi_id = t.id WHERE t.pendaftaran_id = $1 ORDER BY t.id DESC", [id]),
    pool.query("SELECT * FROM notifikasi WHERE pendaftaran_id = $1 ORDER BY id DESC", [id]),
    pool.query(
      `SELECT l.*, a.nama AS admin_nama FROM audit_log l LEFT JOIN pengguna_admin a ON a.id = l.pengguna_id
       WHERE (l.entitas = 'pendaftaran' AND l.entitas_id = $1)
          OR (l.entitas = 'tagihan' AND l.entitas_id IN (SELECT id FROM tagihan WHERE pendaftaran_id = $1))
          OR (l.entitas = 'transaksi' AND l.entitas_id IN (SELECT id FROM transaksi WHERE pendaftaran_id = $1))
       ORDER BY l.id DESC`, [id]),
    konfig(),
    today(),
    pool.query("SELECT * FROM v_jadwal_cicilan WHERE pendaftaran_id = $1 ORDER BY urutan", [id]),
    pool.query("SELECT * FROM v_bill WHERE pendaftaran_id = $1", [id]),
  ]);
  const paket: PaketInfo = p;
  const lite: TagihanLite[] = tagihanLite(tagihan.rows);
  const usiaHari = daysBetween(p.hpht, hariIni);
  const status = p.status_pendaftaran === "aktif" ? badgeInfo(paket, p.jenis_rencana, p.saldo, lite, hariIni, cfg.hari, cfg.toleransi) : null;
  const periodeBaru = periodeDefault(hariIni, cfg.hari);
  // With an installment schedule the next bill is the first installment not yet issued; legacy registrations use the monthly rule.
  const berikut = (jadwal.rows as JadwalBaris[]).find((j) => !j.tagihan_id);
  const targetTercapai = p.saldo >= p.target_50 || p.dp >= p.target_50;
  const sisaPeriode = periodsAfter(hariIni, p.tanggal_milestone, cfg.hari);
  const nominalBaru = nominalTagihan(paket, p.jenis_rencana as Rencana, periodeBaru, p.saldo, lite, cfg.hari);
  const periodeCatchUp = (() => {
    let per = periodeOf(p.tanggal_milestone);
    while (tagihan.rows.some((t) => t.periode === per)) per = nextPeriode(per);
    return per;
  })();
  const catchUp = !targetTercapai && sisaPeriode.length === 0 && hariIni <= p.tanggal_milestone
    ? { periode: periodeCatchUp, nominal: Math.max(0, p.target_50 - p.saldo - lite.filter((t) => t.status !== "lunas").reduce((s, t) => s + t.nominal, 0)), jatuh_tempo: p.tanggal_milestone }
    : null;
  const tagihanBaru = p.status_pendaftaran !== "aktif" || targetTercapai ? null
    : p.jumlah_cicilan ? (berikut ? { periode: berikut.periode, nominal: berikut.nominal } : null)
    : catchUp && catchUp.nominal > 0 ? catchUp
    : lite.some((t) => t.periode === periodeBaru) || nominalBaru <= 0 ? null
    : { periode: periodeBaru, nominal: nominalBaru };
  // Why "Terbitkan tagihan" is unavailable (shown disabled instead of hidden): the period is taken, or the schedule is complete.
  const dibuka = `${periodeBaru}-${String(cfg.hari + 1).padStart(2, "0")}`;
  const tagihanBaruAlasan = p.status_pendaftaran !== "aktif" || tagihanBaru ? null
    : p.jumlah_cicilan ? "Semua termin cicilan sudah diterbitkan."
    : p.saldo >= p.target_50 ? "Target 50% sudah tercapai. Tagihan bulanan tidak diterbitkan lagi."
    : p.dp >= p.target_50 ? "Pendaftar usia ≥28 minggu: hanya tagihan DP 50%, tanpa cicilan bulanan."
    : `Tagihan periode ${periodeBaru} sudah terbit. Tagihan berikutnya dapat diterbitkan mulai ${fmtTgl(dibuka)}.`;
  return {
    pendaftaran: p, tagihan: tagihan.rows, transaksi: transaksi.rows, notifikasi: notifikasi.rows, audit: audit.rows,
    status, usia_kehamilan: { minggu: Math.floor(usiaHari / 7), hari: usiaHari % 7 },
    jadwal: jadwal.rows as JadwalBaris[],
    bill: bill.rows[0] as Bill,
    tagihan_baru: tagihanBaru,
    tagihan_baru_alasan: tagihanBaruAlasan,
    hari_ini: hariIni,
  };
}

export function cekHpht(hpht: string, hariIni: string, batasUsia: number) {
  if (hpht > hariIni) throw new ApiError(422, "VALIDASI", "Data tidak valid.", { hpht: "HPHT tidak boleh melewati hari ini." });
  if (daysBetween(hpht, hariIni) > batasUsia) throw new ApiError(422, "VALIDASI", "Data tidak valid.", { hpht: "HPHT lebih dari 42 minggu yang lalu. Periksa kembali tanggalnya." });
}

const RENCANA = ["minimum", "disarankan"] as const;

/** Digits only, +62/62 and a bare leading 8 become a leading 0 (same form the app sends). */
export { normalisasiHp as normalHp };

export const buatSchema = z.object({
  no_rm: z.string().trim().min(1, "No. RM wajib diisi.").max(30),
  nama: z.string().trim().max(80, "Nama paling banyak 80 karakter.").optional(),
  no_hp: z.string().trim().max(30).optional(),
  faskes_id: z.coerce.number().int().positive("Field ini wajib diisi."),
  cara_persalinan: z.string().trim().min(1, "Pilih cara persalinan."),
  kelas_kamar: z.string().trim().min(1, "Pilih kelas kamar."),
  jenis_rencana: z.enum(RENCANA, "Pilih rencana setoran."),
  hpht: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Field ini wajib diisi."),
  persetujuan_disetujui: z.literal(true, "Persetujuan wajib dicentang."),
  versi_persetujuan: z.string("Versi persetujuan wajib diisi.").trim().min(1, "Versi persetujuan wajib diisi."),
});

const gagalField = (f: Record<string, string>) => new ApiError(422, "VALIDASI", "Data tidak valid.", f);
const KONFLIK_VERSI = () => new ApiError(409, "VERSI_PERSETUJUAN_BERUBAH", "Teks persetujuan telah diperbarui. Muat ulang halaman dan konfirmasi ulang.");

/** Everything `buat` checks and computes before the INSERT. Shared with the CSV import, which validates a whole file before writing any row. */
export async function siapkan(input: z.infer<typeof buatSchema>) {
  const cfg = await konfig();
  const hariIni = await today();
  if (input.versi_persetujuan !== (await persetujuanAktif()).versi) throw KONFLIK_VERSI();
  cekHpht(input.hpht, hariIni, cfg.batasUsia);
  const ada = (await pool.query("SELECT nama, no_hp, dihapus_pada FROM pasien WHERE no_rm = $1", [input.no_rm])).rows[0] as { nama: string; no_hp: string | null; dihapus_pada: Date | null } | undefined;
  if (ada?.dihapus_pada) throw new ApiError(409, "PASIEN_DIHAPUS", "Pasien ini dinonaktifkan. Pulihkan dari Data terhapus terlebih dahulu.", { no_rm: "Pasien dinonaktifkan." });
  const nama = ada ? ada.nama : (input.nama ?? "");
  if (!nama) throw gagalField({ nama: "Nama pasien wajib diisi." });
  // A stored phone is never overwritten; only a patient without one takes the typed number.
  let noHp = ada?.no_hp ?? null;
  const simpanHp = !noHp;
  if (!noHp) {
    noHp = normalisasiHp(input.no_hp ?? "");
    if (!HP_VALID.test(noHp)) throw gagalField({ no_hp: "Nomor HP harus 10 sampai 13 digit angka." });
  }
  const pasien = { nama, no_hp: noHp, baru: !ada, simpanHp };
  const [cara, kelas] = await Promise.all([
    pool.query("SELECT 1 FROM opsi_cara_persalinan WHERE nama = $1 AND aktif", [input.cara_persalinan]),
    pool.query("SELECT 1 FROM opsi_kelas_kamar WHERE nama = $1 AND aktif", [input.kelas_kamar]),
  ]);
  if (!cara.rowCount) throw gagalField({ cara_persalinan: "Cara persalinan tidak tersedia." });
  if (!kelas.rowCount) throw gagalField({ kelas_kamar: "Kelas kamar tidak tersedia." });
  const total = await tarifPaket(input.faskes_id, input.cara_persalinan, input.kelas_kamar);
  if (total == null) throw gagalField({ faskes_id: "Harga belum diatur untuk faskes ini." });
  const paket = (await paketUntuk(input.cara_persalinan, input.kelas_kamar))!;
  const pk = { tarif_total: total, setoran_min_bulanan: Number(paket.setoran_min_bulanan) };
  const n = hitungPaket(Number(pk.tarif_total), input.hpht, cfg.dpPersen, cfg.targetPersen, cfg.milestoneMinggu, cfg.hplMinggu, hariIni);
  return { input, pasien, paketId: paket.id as number, pk, n };
}

export type Siap = Awaited<ReturnType<typeof siapkan>>;

/** Writes one prepared registration inside the caller's transaction. */
export async function sisip(c: PoolClient, p: Siap, adminId: number) {
  const { input, pasien, pk, n } = p;
  try {
    // savepoint: a failed INSERT must not abort the caller's whole transaction before it can report which row failed
    await c.query("SAVEPOINT sisip_pendaftaran");
    // Consent version is re-checked inside the transaction. SHARE mode conflicts with the EXCLUSIVE lock persetujuan.ts takes on save: a save
    // that already committed is seen by the SELECT below, and no save can commit until this transaction ends, so the recorded version is the
    // active one at commit time. (A save in progress makes this wait. Inserts into teks_persetujuan only happen in that save path.)
    await c.query("LOCK TABLE teks_persetujuan IN SHARE MODE");
    const aktif = (await c.query("SELECT versi FROM teks_persetujuan ORDER BY id DESC LIMIT 1")).rows[0]?.versi;
    if (input.versi_persetujuan !== aktif) throw KONFLIK_VERSI();
    // Name and phone written to the registration are the stored patient's, so the registration and pasien never differ.
    let nama = pasien.nama;
    let noHp = pasien.no_hp;
    if (pasien.baru) {
      const baru = await c.query("INSERT INTO pasien (no_rm, nama, no_hp) VALUES ($1,$2,$3) ON CONFLICT (no_rm) DO NOTHING RETURNING no_rm", [input.no_rm, pasien.nama, pasien.no_hp]);
      if (baru.rowCount) await c.query("SELECT catat_audit($1,'buat','pasien',NULL,NULL,$2)", [adminId, JSON.stringify({ no_rm: input.no_rm, nama: pasien.nama, sumber: "admin" })]);
      else {
        // Created in parallel (an app login): use what is stored, never the typed name, and refuse a deactivated patient.
        const ada = (await c.query("SELECT nama, no_hp, dihapus_pada FROM pasien WHERE no_rm = $1", [input.no_rm])).rows[0] as { nama: string; no_hp: string | null; dihapus_pada: Date | null };
        if (ada.dihapus_pada) throw new ApiError(409, "PASIEN_DIHAPUS", "Pasien ini dinonaktifkan. Pulihkan dari Data terhapus terlebih dahulu.", { no_rm: "Pasien dinonaktifkan." });
        nama = ada.nama;
        if (ada.no_hp) noHp = ada.no_hp;
        else await c.query("UPDATE pasien SET no_hp = $2 WHERE no_rm = $1 AND no_hp IS NULL", [input.no_rm, noHp]);
      }
    } else if (pasien.simpanHp) {
      noHp = (await c.query("UPDATE pasien SET no_hp = coalesce(no_hp, $2) WHERE no_rm = $1 RETURNING no_hp", [input.no_rm, pasien.no_hp])).rows[0]?.no_hp ?? noHp;
    }
    const { rows } = await c.query(
      `INSERT INTO pendaftaran (nama, no_rm, no_hp, faskes_id, paket_id, jenis_rencana, hpht, tanggal_milestone, perkiraan_hpl, tarif_total, dp, target_50, setoran_min_bulanan,
                                persetujuan_versi, persetujuan_pada, persetujuan_sumber, persetujuan_admin_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now(),'admin',$15) RETURNING id`,
      [nama, input.no_rm, noHp, input.faskes_id, p.paketId, input.jenis_rencana, input.hpht,
       n.tanggal_milestone, n.perkiraan_hpl, pk.tarif_total, n.dp, n.target_50, pk.setoran_min_bulanan, input.versi_persetujuan, adminId],
    );
    await c.query("SELECT catat_audit($1,'buat','pendaftaran',$2,NULL,$3)", [adminId, rows[0].id, JSON.stringify({ nama, no_rm: input.no_rm, sumber: "admin", persetujuan_versi: input.versi_persetujuan, pasien_baru: pasien.baru })]);
    await c.query("RELEASE SAVEPOINT sisip_pendaftaran");
    return rows[0].id as number;
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT sisip_pendaftaran");
    if ((e as { code?: string }).code === "23505") throw new ApiError(409, "DUPLIKAT", "No. RM ini sudah memiliki pendaftaran yang berjalan.", { no_rm: "Sudah terdaftar." });
    if ((e as { code?: string }).code === "23503") throw new ApiError(422, "VALIDASI", "Data tidak valid.", { faskes_id: "Faskes tidak ditemukan." });
    throw e;
  }
}

export async function buat(input: z.infer<typeof buatSchema>, adminId: number) {
  const siap = await siapkan(input);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const id = await sisip(c, siap, adminId);
    await c.query("COMMIT");
    return { id };
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

export type OpsiPasien = { no_rm: string; nama: string; no_hp: string | null; berjalan: boolean };
export type OpsiHarga = { nama: string; harga: Record<number, number> };

export async function opsiForm() {
  const [m, pasien, setuju, tarif] = await Promise.all([
    daftarMaster(),
    pool.query(`SELECT p.no_rm, p.nama, p.no_hp,
                       EXISTS (SELECT 1 FROM pendaftaran_aktif d WHERE d.no_rm = p.no_rm AND d.status_pendaftaran NOT IN ('ditolak','kedaluwarsa')) AS berjalan
                FROM pasien_aktif p ORDER BY p.nama`),
    persetujuanAktif(),
    daftarTarifPaket(),
  ]);
  return {
    persetujuan: { versi: setuju.versi, paragraf: setuju.paragraf },
    faskes: m.faskes.map((f) => ({ id: f.id, nama: f.nama })),
    cara: m.cara.filter((c) => c.aktif).map((c) => ({ nama: c.nama, harga: c.harga })) as OpsiHarga[],
    kelas: m.kelas.filter((k) => k.aktif).map((k) => ({ nama: k.nama, harga: k.harga, tier: k.tier, setoran_min_bulanan: k.setoran_min_bulanan })) as (OpsiHarga & { tier: string; setoran_min_bulanan: number })[],
    pasien: pasien.rows as OpsiPasien[],
    /** Total tariff per faskes id, keyed "cara|kelas": the same value `siapkan` stores (tarif_paket, so an explicit package price wins over cara + kelas). */
    tarif: Object.fromEntries(tarif.map((t) => [`${t.cara}|${t.kelas}`, t.tarif])) as Record<string, Record<number, number | null>>,
  };
}

const setoranSchema = z.object({
  tanggal_bayar: z.string("Field ini wajib diisi.").regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD."),
  nominal: z.coerce.number("Nominal harus berupa angka.").int("Nominal harus bilangan bulat.").positive("Nominal harus lebih dari 0.").max(10_000_000_000),
  tagihan_id: z.number().int().positive().nullable().optional(),
  kanal_id: z.number("Pilih metode pembayaran.").int().positive("Pilih metode pembayaran."),
});

/** Manual deposit confirmation by finance (bank transfer or cash, checked the next day; kanal_id = the method used). Rules (pay date today or earlier, under-payment, ownership of the bill, closing a waiting gateway payment) live in konfirmasi_setoran.
 *  `bukti` (optional, already validated by `bacaBerkasBukti`) is stored with the deposit in the same transaction. */
export async function konfirmasiSetoranManual(id: number, raw: unknown, adminId: number, bukti?: { nama: string; tipe: string; isi: Buffer }) {
  const b = setoranSchema.parse(raw);
  const args = [id, b.tanggal_bayar, b.nominal, b.tagihan_id ?? null, adminId, b.kanal_id];
  if (!bukti) return panggil("konfirmasi_setoran", args);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const t = (await c.query("SELECT * FROM konfirmasi_setoran($1,$2,$3,$4,$5,$6)", args)).rows[0];
    await c.query("INSERT INTO bukti_setoran (transaksi_id, nama_berkas, tipe_berkas, ukuran_berkas, isi_berkas) VALUES ($1,$2,$3,$4,$5)", [t.id, bukti.nama, bukti.tipe, bukti.isi.length, bukti.isi]);
    await c.query("COMMIT");
    return t;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

/** Run a DB state-transition function and return its row. */
export async function panggil(fn: string, args: unknown[]) {
  const ph = args.map((_, i) => `$${i + 1}`).join(",");
  return (await pool.query(`SELECT * FROM ${fn}(${ph})`, args)).rows[0];
}
