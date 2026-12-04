// Payment proofs ("bukti bayar", contract E-13 / E-15, KLM-01..11). Behind konfigurasi.fitur_klaim_aktif (on since migration 0022).
// A claim only reports a transfer; the balance changes when the deposit arrives (see terima_setoran_api), which settles the claim.
import { z } from "zod";
import { ApiError } from "@/lib/api";
import type { Halaman, PasienApp } from "@/lib/app-api";
import { pool } from "@/lib/db";
import { periksaBerkas, simpanBerkas } from "@/lib/services/berkas";
import { bangunMetode, kanalAktif } from "@/lib/services/pembayaran";
import { konfig } from "@/lib/services/pendaftaran";

export type KlaimRow = {
  id: number; nomor: string; nomor_tagihan: string; nominal_transfer: number | string; tanggal_transfer: string; bank_asal: string | null; nama_pengirim: string | null;
  status: string; alasan_penolakan: string | null; dikirim_pada: string; sumber: string; kode_metode: string | null; catatan: string | null;
};

export const klaimDto = (k: KlaimRow) => ({
  id_klaim: k.nomor, id_tagihan: k.nomor_tagihan, nominal_transfer: Number(k.nominal_transfer), tanggal_transfer: k.tanggal_transfer,
  bank_asal: k.bank_asal, nama_pengirim: k.nama_pengirim, url_file_bukti: null, status_klaim: k.status,
  alasan_penolakan_klaim: k.alasan_penolakan, dikirim_pada: k.dikirim_pada, sumber: k.sumber, kode_metode: k.kode_metode,
});

const KOLOM = `k.id, k.nomor, g.nomor AS nomor_tagihan, k.nominal_transfer, k.tanggal_transfer, k.bank_asal, k.nama_pengirim, k.status, k.alasan_penolakan, k.dikirim_pada, k.sumber, k.kode_metode, k.catatan`;
const DARI = `klaim_pembayaran k JOIN tagihan g ON g.id = k.tagihan_id`;

async function wajibFitur() {
  if (!(await konfig()).klaimAktif) throw new ApiError(403, "FITUR_TIDAK_AKTIF", "Fitur ini belum tersedia.");
}

const tanggal = z.string("Field ini wajib diisi.").regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD.");
const formSchema = z.object({
  id_tagihan: z.string("Field ini wajib diisi.").trim().min(1, "Field ini wajib diisi."),
  kode_metode: z.string().trim().min(1).max(60).default("transfer_bank_manual"),
  nama_pengirim: z.string().trim().max(100).optional(),
  tanggal_transfer: tanggal.optional(),
  // D3: no longer asked; still accepted from older clients.
  bank_asal: z.string().trim().max(60).optional(),
  nominal_transfer: z.coerce.number("Nominal harus berupa angka.").int("Nominal harus bilangan bulat.").positive("Nominal harus lebih dari 0.").max(10_000_000_000).optional(),
});

const PESAN_ISIAN: Record<string, string> = {
  nama_pengirim: "Isi nama pengirim sesuai rekening yang dipakai transfer.",
  tanggal_transfer: "Field ini wajib diisi.",
};

/**
 * E-13. `form` is the multipart body; `kunci` the Idempotency-Key header. The method's own `bukti` rules (from the same builder that
 * feeds `pembayaran.metode[]`) decide which fields and file types are required. Ownership, "not lunas", one pending proof per bill
 * and the 5-per-hour limit are enforced in ajukan_klaim.
 */
export async function ajukanKlaim(pasien: PasienApp, form: FormData, kunci: string | null) {
  await wajibFitur();
  const parsed = formSchema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string" && v !== "")));
  const fields: Record<string, string> = {};
  if (!parsed.success) for (const i of parsed.error.issues) fields[i.path.join(".") || "_"] ??= i.message;
  const berkas = form.get("file_bukti");
  const adaBerkas = berkas instanceof File && berkas.size > 0;
  const b = parsed.success ? parsed.data : null;
  const metode = b ? bangunMetode(await kanalAktif(), { nomor: b.id_tagihan, nominal: 1 }).find((m) => m.kode === b.kode_metode) : undefined;
  if (b && !metode) fields.kode_metode ??= "Metode pembayaran tidak tersedia.";
  else if (b && !metode?.bukti) fields.kode_metode ??= "Metode ini tidak memakai bukti bayar.";
  for (const isian of metode?.bukti?.isian ?? []) if (b && !(b as Record<string, unknown>)[isian]) fields[isian] ??= PESAN_ISIAN[isian] ?? "Field ini wajib diisi.";
  if (metode?.bukti?.wajib && !adaBerkas) fields.file_bukti = "Field ini wajib diisi.";
  if (Object.keys(fields).length) throw new ApiError(422, "VALIDATION_ERROR", "Data tidak valid.", fields);
  const f = adaBerkas ? await periksaBerkas(berkas as File) : null;

  const p = (await pool.query("SELECT id, status_pendaftaran FROM pendaftaran_aktif WHERE no_rm = $1 ORDER BY id DESC LIMIT 1", [pasien.no_rm])).rows[0];
  // A replay of a known Idempotency-Key is answered by ajukan_klaim itself (original claim, or 409 when the request differs), whatever the status is now.
  const ulang = kunci ? (await pool.query("SELECT 1 FROM klaim_pembayaran k JOIN pendaftaran q ON q.id = k.pendaftaran_id WHERE q.no_rm = $1 AND k.kunci_idempotensi = $2", [pasien.no_rm, kunci])).rowCount : 0;
  if (!ulang && (!p || p.status_pendaftaran !== "aktif")) throw new ApiError(409, "PENDAFTARAN_TIDAK_AKTIF", "Pendaftaran Tabulin belum aktif.");
  // Resolve the bill number without an owner filter: ajukan_klaim itself refuses a bill of another patient.
  const g = (await pool.query("SELECT id FROM tagihan WHERE nomor = $1", [b!.id_tagihan])).rows[0];
  if (!g) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  const k = (await pool.query("SELECT id FROM ajukan_klaim($1,$2,'aplikasi',$3,$4,$5,$6,$7,NULL,$8,$9,$10,$11,NULL)", [
    g.id, pasien.no_rm, b!.kode_metode, b!.nominal_transfer ?? null, b!.tanggal_transfer, b!.bank_asal ?? null, b!.nama_pengirim, ...simpanBerkas(f), kunci,
  ])).rows[0];
  return klaimDto((await pool.query(`SELECT ${KOLOM} FROM ${DARI} WHERE k.id = $1`, [k.id])).rows[0]);
}

/** Patient withdraws a proof that still waits for the cashier (wrong photo) and may send another one. Ownership is checked in batalkan_klaim. */
export async function batalkanKlaim(pasien: PasienApp, nomorKlaim: string) {
  await wajibFitur();
  const k = (await pool.query("SELECT id FROM klaim_pembayaran WHERE nomor = $1", [nomorKlaim])).rows[0];
  if (!k) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  await pool.query("SELECT id FROM batalkan_klaim($1,$2,NULL)", [k.id, pasien.no_rm]);
  return klaimDto((await pool.query(`SELECT ${KOLOM} FROM ${DARI} WHERE k.id = $1`, [k.id])).rows[0]);
}

const adminSchema = z.object({
  sumber: z.enum(["whatsapp", "kasir"], "Pilih sumber bukti."),
  nama_pengirim: z.string().trim().max(100).optional(),
  tanggal_transfer: tanggal,
  catatan: z.string().trim().max(500).optional(),
});

/** Admin "Input bukti" (proof sent by WhatsApp, or cash at the cashier without a photo). Same server rules as E-13. */
export async function inputBuktiAdmin(tagihanId: number, form: FormData, adminId: number) {
  const b = adminSchema.parse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string" && v !== "")));
  const berkas = form.get("file_bukti");
  const adaBerkas = berkas instanceof File && berkas.size > 0;
  if (b.sumber === "whatsapp" && !adaBerkas) throw new ApiError(422, "VALIDASI", "Data tidak valid.", { file_bukti: "Foto bukti wajib untuk kiriman WhatsApp." });
  if (b.sumber === "whatsapp" && !b.nama_pengirim) throw new ApiError(422, "VALIDASI", "Data tidak valid.", { nama_pengirim: "Isi nama pengirim sesuai rekening yang dipakai transfer." });
  const f = adaBerkas ? await periksaBerkas(berkas as File) : null;
  const kode = b.sumber === "kasir" ? "tunai" : "transfer_bank_manual";
  const k = (await pool.query("SELECT id, nomor, status FROM ajukan_klaim($1,NULL,$2,$3,NULL,$4,NULL,$5,$6,$7,$8,$9,NULL,$10)", [
    tagihanId, b.sumber, kode, b.tanggal_transfer, b.nama_pengirim ?? null, b.catatan ?? null, ...simpanBerkas(f), adminId,
  ])).rows[0];
  return { id: k.id, nomor: k.nomor, status: k.status };
}

const daftarSchema = z.object({
  id_tagihan: z.string().trim().min(1).optional(),
  status_klaim: z.enum(["menunggu_konfirmasi", "dikonfirmasi", "ditolak", "dibatalkan"], "Status klaim tidak dikenal.").optional(),
});

/** E-15. Default: every claim except the settled ones (those already show up in the ledger). */
export async function daftarKlaim(pasien: PasienApp, url: URL, h: Halaman) {
  await wajibFitur();
  const q = daftarSchema.parse(Object.fromEntries(url.searchParams));
  const { rows } = await pool.query(
    `SELECT ${KOLOM} FROM ${DARI} JOIN pendaftaran_aktif p ON p.id = k.pendaftaran_id
     WHERE p.no_rm = $1 AND ($2::text IS NULL OR g.nomor = $2) AND (($3::text IS NULL AND k.status NOT IN ('dikonfirmasi','dibatalkan')) OR k.status = $3)
     ORDER BY k.id DESC LIMIT $4 OFFSET $5`,
    [pasien.no_rm, q.id_tagihan ?? null, q.status_klaim ?? null, h.limit + 1, h.offset],
  );
  return rows.map(klaimDto);
}

/** Claims of one bill (contract TGH-10, shown in E-07). Empty while the feature is off. */
export async function klaimTagihan(noRm: string, nomorTagihan: string) {
  if (!(await konfig()).klaimAktif) return [];
  const { rows } = await pool.query(
    `SELECT ${KOLOM} FROM ${DARI} JOIN pendaftaran_aktif p ON p.id = k.pendaftaran_id WHERE p.no_rm = $1 AND g.nomor = $2 AND k.status <> 'dibatalkan' ORDER BY k.id DESC`, [noRm, nomorTagihan]);
  return rows.map(klaimDto);
}

// ---------- admin side ----------
export type KlaimAdmin = KlaimRow & { tagihan_id: number; nama_berkas: string | null; ukuran_berkas: number | null };

export async function klaimPendaftaran(pendaftaranId: number) {
  return (await pool.query(`SELECT ${KOLOM}, k.tagihan_id, k.nama_berkas, k.ukuran_berkas FROM ${DARI} WHERE k.pendaftaran_id = $1 ORDER BY k.id DESC`, [pendaftaranId])).rows as KlaimAdmin[];
}

/** Proof attached by the admin to a manually confirmed deposit (table bukti_setoran, migration 0022_konfirmasi_manual_tagihan_gateway). Validated by `periksaBerkas` (lib/services/berkas.ts). */
export async function berkasSetoran(transaksiId: number) {
  const k = (await pool.query("SELECT nama_berkas, tipe_berkas, isi_berkas FROM bukti_setoran WHERE transaksi_id = $1", [transaksiId])).rows[0];
  if (!k) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  return { nama: k.nama_berkas as string, tipe: k.tipe_berkas as string, isi: k.isi_berkas as Buffer };
}
