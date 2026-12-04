// Payment-proof files (bukti bayar). Today the bytes live in Postgres (klaim_pembayaran.isi_berkas, bytea), reachable only through
// authenticated routes. Every read and write goes through this module, so moving to object storage (R2 / Vercel Blob with signed
// short-lived reads) at ~250 MB or at the production move changes only this file. Never SELECT isi_berkas in list queries.
import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";

/** Proof rules shared by E-13 (app) and the admin "Input bukti" route; also sent to the app in `pembayaran.metode[].bukti`. */
export const ATURAN_BUKTI = { tipe: ["image/jpeg", "image/png"] as string[], maks_kb: 1024 };

// The declared type must match the file's first bytes, so a renamed file cannot slip through.
const TANDA: Record<string, number[]> = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] };
const cocok = (tipe: string, b: Buffer) => TANDA[tipe]?.every((x, i) => b[i] === x) ?? false;

export type Berkas = { nama: string; tipe: string; isi: Buffer };

// Whole multipart body cap: the file limit plus room for the text fields and part headers.
const MAKS_BODY = ATURAN_BUKTI.maks_kb * 1024 + 64 * 1024;
const terlaluBesar = () => new ApiError(413, "BERKAS_TERLALU_BESAR", `Ukuran berkas maksimal ${ATURAN_BUKTI.maks_kb / 1024} MB.`);

/**
 * Reads a proof upload with a size cap enforced while streaming, so an oversized body is refused before it is held in memory
 * (Content-Length is checked first; chunked bodies without it are counted as they arrive).
 */
export async function bacaFormBukti(req: Request): Promise<FormData> {
  const len = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(len) && len > MAKS_BODY) throw terlaluBesar();
  const invalid = () => new ApiError(422, "VALIDASI", "Data tidak valid.", { _: "Body harus multipart/form-data." });
  if (!req.body) throw invalid();
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAKS_BODY) {
      await reader.cancel().catch(() => {});
      throw terlaluBesar();
    }
    parts.push(value);
  }
  const body = Buffer.concat(parts);
  return new Response(body, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData().catch(() => {
    throw invalid();
  });
}

/** Validates an uploaded proof (type allowlist, size cap, magic bytes) and returns it ready to store. */
export async function periksaBerkas(f: File): Promise<Berkas> {
  const tipe = f.type.toLowerCase();
  if (!ATURAN_BUKTI.tipe.includes(tipe)) throw new ApiError(415, "TIPE_BERKAS_TIDAK_DIDUKUNG", "Tipe berkas tidak didukung. Gunakan JPG atau PNG.");
  if (f.size > ATURAN_BUKTI.maks_kb * 1024) throw terlaluBesar();
  const isi = Buffer.from(await f.arrayBuffer());
  if (!cocok(tipe, isi)) throw new ApiError(415, "TIPE_BERKAS_TIDAK_DIDUKUNG", "Isi berkas tidak sesuai tipenya.");
  const nama = f.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "bukti";
  return { nama, tipe, isi };
}

/**
 * Storage parameters for a validated file, passed to ajukan_klaim (nama, tipe, isi). With bytea storage the bytes go into the claim row
 * in the same transaction; with object storage this would upload and return a key instead.
 */
export function simpanBerkas(b: Berkas | null): [string | null, string | null, Buffer | null] {
  return b ? [b.nama, b.tipe, b.isi] : [null, null, null];
}

/** Name, type and size of a claim's proof without its bytes (ETag check). 404 when the claim has no file. */
export async function metaBerkas(klaimId: number): Promise<{ ukuran: number }> {
  const k = (await pool.query("SELECT ukuran_berkas, isi_berkas IS NOT NULL AS ada FROM klaim_pembayaran WHERE id = $1", [klaimId])).rows[0];
  if (!k || !k.ada) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  return { ukuran: Number(k.ukuran_berkas) };
}

/** The proof of one claim, for the admin viewer. 404 when the claim has no file (cash at the cashier). */
export async function ambilBerkas(klaimId: number): Promise<Berkas & { ukuran: number }> {
  const k = (await pool.query("SELECT nama_berkas, tipe_berkas, ukuran_berkas, isi_berkas FROM klaim_pembayaran WHERE id = $1", [klaimId])).rows[0];
  if (!k || !k.isi_berkas) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  return { nama: k.nama_berkas, tipe: k.tipe_berkas, isi: k.isi_berkas as Buffer, ukuran: Number(k.ukuran_berkas) };
}

/** Storage gauge for /api/health and the dashboard: size of the proof table (free tier is 0.5 GB; move files out at 250 MB). */
export async function ukuranPenyimpanan() {
  const r = (await pool.query("SELECT pg_total_relation_size('klaim_pembayaran')::bigint AS b, count(*) FILTER (WHERE isi_berkas IS NOT NULL)::int AS n FROM klaim_pembayaran")).rows[0];
  return { berkas_bukti_bytes: Number(r.b), jumlah_berkas: r.n as number, batas_pindah_bytes: 250 * 1024 * 1024 };
}
