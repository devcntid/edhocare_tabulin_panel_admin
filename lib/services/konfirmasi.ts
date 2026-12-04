// Finance side of the MVP payment flow (exec plan tabulin-mvp-bayar-transfer-tunai §4, §6): Konfirmasi setoran queue, Tandai lunas,
// and the Rekening tujuan transfer shown to patients in pembayaran.metode[].
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";
import { ambilHalaman } from "@/lib/services/daftar";
import { panggil } from "@/lib/services/pendaftaran";

const lunasSchema = z.object({
  kanal_id: z.number("Pilih metode pembayaran.").int().positive("Pilih metode pembayaran."),
  tanggal_bayar: z.string("Field ini wajib diisi.").regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD."),
  nominal: z.number().int().positive().max(10_000_000_000).optional(),
});

/** Tandai lunas one bill (D2: today or earlier). Rules live in konfirmasi_setoran, which also settles the bill's pending proof. */
export async function tandaiLunas(tagihanId: number, raw: unknown, adminId: number) {
  const b = lunasSchema.parse(raw);
  const g = (await pool.query("SELECT g.pendaftaran_id, g.nominal FROM tagihan g JOIN pendaftaran_aktif p ON p.id = g.pendaftaran_id WHERE g.id = $1", [tagihanId])).rows[0];
  if (!g) throw new ApiError(404, "TIDAK_DITEMUKAN", "Tagihan tidak ditemukan.");
  return panggil("konfirmasi_setoran", [g.pendaftaran_id, b.tanggal_bayar, b.nominal ?? Number(g.nominal), tagihanId, adminId, b.kanal_id]);
}

// ---------- queue ----------
export type BuktiMenunggu = {
  klaim_id: number; nomor_klaim: string; sumber: string; nama_pengirim: string | null; tanggal_transfer: string; dikirim_pada: string; catatan: string | null;
  nominal_transfer: number; kode_metode: string | null;
  ada_berkas: boolean; tagihan_id: number; nomor_tagihan: string; jenis: string; nominal: number; pendaftaran_id: number; nama: string; nomor_pendaftaran: string;
};

/** Pending proofs across all patients, oldest first. Never reads the file bytes. */
export async function antreanBukti(opts: { page?: number; per?: number }) {
  return ambilHalaman<BuktiMenunggu>({
    dari: `klaim_pembayaran k JOIN tagihan g ON g.id = k.tagihan_id JOIN pendaftaran_aktif r ON r.id = k.pendaftaran_id
           WHERE k.status = 'menunggu_konfirmasi' AND r.status_pendaftaran = 'aktif'`,
    args: [], page: opts.page, per: opts.per, urut: "k.dikirim_pada, k.id",
    pilihan: `k.id AS klaim_id, k.nomor AS nomor_klaim, k.sumber, k.nama_pengirim, k.tanggal_transfer, k.dikirim_pada, k.catatan, k.nominal_transfer, k.kode_metode, k.ukuran_berkas IS NOT NULL AS ada_berkas,
              g.id AS tagihan_id, g.nomor AS nomor_tagihan, g.jenis, g.nominal, r.id AS pendaftaran_id, r.nama, r.nomor AS nomor_pendaftaran`,
  });
}

export type TagihanTerbukaAdmin = {
  tagihan_id: number; nomor_tagihan: string; jenis: string; nominal: number; jatuh_tempo: string; status_tampil: string;
  pendaftaran_id: number; nama: string; nomor_pendaftaran: string; alasan_ditolak: string | null;
};

/** Unpaid bills without a pending proof (active registrations), earliest due first; the last rejection reason is shown with them. */
export async function tagihanBelumDibayar(opts: { page?: number; per?: number }) {
  return ambilHalaman<TagihanTerbukaAdmin>({
    dari: `v_tagihan_status g JOIN pendaftaran_aktif r ON r.id = g.pendaftaran_id
           WHERE g.status = 'belum_dibayar' AND g.status_tampil <> 'menunggu_konfirmasi' AND r.status_pendaftaran = 'aktif'
             AND NOT EXISTS (SELECT 1 FROM pembayaran_gateway pg WHERE pg.tagihan_id = g.id AND pg.status = 'menunggu')`,
    args: [], page: opts.page, per: opts.per, urut: "g.jatuh_tempo, g.id",
    pilihan: `g.id AS tagihan_id, g.nomor AS nomor_tagihan, g.jenis, g.nominal, g.jatuh_tempo, g.status_tampil, r.id AS pendaftaran_id, r.nama, r.nomor AS nomor_pendaftaran,
              (SELECT k.alasan_penolakan FROM klaim_pembayaran k WHERE k.tagihan_id = g.id ORDER BY k.id DESC LIMIT 1) AS alasan_ditolak`,
  });
}

// ---------- rekening tujuan ----------
export type Rekening = { instruksi_id: number | null; nama_bank: string | null; nomor_rekening: string | null; nama_rekening: string | null };

async function kanalTransfer() {
  const k = (await pool.query("SELECT id FROM kanal_pembayaran WHERE kode = 'transfer_bank_manual'")).rows[0];
  if (!k) throw new ApiError(404, "TIDAK_DITEMUKAN", "Metode transfer bank tidak ditemukan.");
  return Number(k.id);
}

/** The account row = the first active instruksi row of transfer_bank_manual (the builder reads the first row that has a number). */
export async function rekeningTujuan() {
  const kanalId = await kanalTransfer();
  const r = (await pool.query(
    "SELECT id, nama_bank, nomor_rekening, nama_rekening FROM instruksi_pembayaran WHERE kanal_id = $1 AND aktif ORDER BY (coalesce(btrim(nomor_rekening),'') = ''), urutan, id LIMIT 1", [kanalId])).rows[0];
  const riwayat = (await pool.query(
    `SELECT l.id, l.dibuat_pada, l.sebelum, l.sesudah, a.nama AS admin_nama FROM audit_log l LEFT JOIN pengguna_admin a ON a.id = l.pengguna_id
     WHERE l.aksi = 'ubah_rekening' ORDER BY l.id DESC LIMIT 50`)).rows as { id: number; dibuat_pada: string; sebelum: Rekening | null; sesudah: Rekening & { catatan: string }; admin_nama: string | null }[];
  const rekening: Rekening = r ? { instruksi_id: r.id, nama_bank: r.nama_bank, nomor_rekening: r.nomor_rekening, nama_rekening: r.nama_rekening } : { instruksi_id: null, nama_bank: null, nomor_rekening: null, nama_rekening: null };
  return { rekening, riwayat };
}

export const rekeningSchema = z.object({
  nama_bank: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(60),
  nomor_rekening: z.string("Field ini wajib diisi.").trim().regex(/^[0-9]{6,20}$/, "Nomor rekening 6 sampai 20 digit angka."),
  nama_rekening: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi.").max(80),
  catatan: z.string("Catatan wajib diisi.").trim().min(1, "Catatan wajib diisi.").max(500),
});

/** Change the account (keuangan, super_admin). Old -> new + catatan go to audit_log ("Riwayat perubahan rekening"). */
export async function ubahRekening(raw: unknown, adminId: number) {
  const b = rekeningSchema.parse(raw);
  const kanalId = await kanalTransfer();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // Serialize saves on the channel row: with no account row yet, FOR UPDATE below locks nothing and two first saves would both insert.
    await c.query("SELECT 1 FROM kanal_pembayaran WHERE id = $1 FOR UPDATE", [kanalId]);
    const lama = (await c.query(
      "SELECT id, nama_bank, nomor_rekening, nama_rekening FROM instruksi_pembayaran WHERE kanal_id = $1 AND aktif ORDER BY (coalesce(btrim(nomor_rekening),'') = ''), urutan, id LIMIT 1 FOR UPDATE", [kanalId])).rows[0];
    let id: number;
    if (lama) {
      id = Number(lama.id);
      await c.query("UPDATE instruksi_pembayaran SET nama_bank = $2, nomor_rekening = $3, nama_rekening = $4 WHERE id = $1", [id, b.nama_bank, b.nomor_rekening, b.nama_rekening]);
    } else {
      id = Number((await c.query(
        "INSERT INTO instruksi_pembayaran (kanal_id, judul, isi, nama_bank, nomor_rekening, nama_rekening, urutan) VALUES ($1,'Rekening tujuan','Transfer sesuai nominal tagihan ke rekening ini.',$2,$3,$4,0) RETURNING id",
        [kanalId, b.nama_bank, b.nomor_rekening, b.nama_rekening])).rows[0].id);
    }
    await c.query("SELECT catat_audit($1,'ubah_rekening','instruksi_pembayaran',$2,$3,$4)", [
      adminId, id,
      lama ? JSON.stringify({ nama_bank: lama.nama_bank, nomor_rekening: lama.nomor_rekening, nama_rekening: lama.nama_rekening }) : null,
      JSON.stringify({ nama_bank: b.nama_bank, nomor_rekening: b.nomor_rekening, nama_rekening: b.nama_rekening, catatan: b.catatan }),
    ]);
    await c.query("COMMIT");
    return { instruksi_id: id };
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
