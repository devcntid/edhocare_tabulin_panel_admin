// Method-agnostic `pembayaran` block on a bill (exec plan tabulin-mvp-bayar-transfer-tunai §3, decision D5).
// Built when the API answers from the ACTIVE kanal_pembayaran rows + their instruksi_pembayaran + the bill + its latest claim,
// so a rekening change reaches every open bill at once and switching VA <-> transfer is a backend-only change.
import { pool } from "@/lib/db";
import { ATURAN_BUKTI } from "@/lib/services/berkas";
import { konfig } from "@/lib/services/pendaftaran";

export type DetailBaris = { label: string; nilai: string; salin: boolean; utama?: boolean };
export type Bukti = { wajib: boolean; tipe: string[]; maks_kb: number; isian: string[] };
export type Metode = {
  kode: string; jenis: "transfer" | "va" | "tunai" | "qris" | "lainnya"; nama: string; nominal: number | null;
  detail: DetailBaris[]; catatan: string | null; langkah: string[]; tautan_bayar: string | null; bukti: Bukti | null;
};
export type StatusBayar = "belum_dibayar" | "menunggu_konfirmasi" | "ditolak" | "lunas" | "lewat_jatuh_tempo";
export type KlaimTerakhir = { id_klaim: string; status: string; nama_pengirim: string | null; tanggal_transfer: string; dikirim_pada: string; alasan_penolakan: string | null };
export type Pembayaran = {
  status: StatusBayar; dapat_dibayar: boolean; pesan_status: { nada: "info" | "sukses" | "bahaya"; teks: string };
  metode: Metode[]; klaim_terakhir: KlaimTerakhir | null;
};

/** Proof fields the patient fills in (D3: no bank asal). */
export const ISIAN_BUKTI = ["nama_pengirim", "tanggal_transfer"];

type Kanal = {
  kode: string; nama: string; jenis: string; metode_gateway: string | null;
  nama_bank: string | null; nomor_rekening: string | null; nama_rekening: string | null; langkah: string[];
};

/** Active methods in display order, with the first instruksi row that carries an account and all active steps. */
export async function kanalAktif(): Promise<Kanal[]> {
  const { rows } = await pool.query(
    `SELECT k.kode, k.nama, k.jenis, k.metode_gateway, r.nama_bank, r.nomor_rekening, r.nama_rekening,
            coalesce((SELECT array_agg(i.isi ORDER BY i.urutan, i.id) FROM instruksi_pembayaran i WHERE i.kanal_id = k.id AND i.aktif), '{}') AS langkah
     FROM kanal_pembayaran k
     LEFT JOIN LATERAL (SELECT nama_bank, nomor_rekening, nama_rekening FROM instruksi_pembayaran i
                        WHERE i.kanal_id = k.id AND i.aktif AND coalesce(btrim(i.nomor_rekening), '') <> '' ORDER BY i.urutan, i.id LIMIT 1) r ON true
     WHERE k.aktif ORDER BY k.urutan, k.id`);
  return rows as Kanal[];
}

export type TagihanBayar = {
  id: number; nomor: string; nominal: number; status: string; status_tampil: string; jatuh_tempo: string;
  status_pendaftaran?: string; no_va?: string | null; nama_va?: string | null; bank_va?: string | null;
};

const CATATAN_TRANSFER = "Transfer dari ATM, mobile banking, atau teller. Nominal tepat memudahkan tim keuangan mencocokkan mutasi.";
const CATATAN_TUNAI = "Tunjukkan nomor tagihan ini di kasir RS; status berubah setelah kasir mengonfirmasi.";

/**
 * Methods for one bill (or for no bill, `g` = null: the Instruksi screen without an active bill; nominal is then null and
 * the cash method has no bill number row). A method that cannot be shown completely is left out, e.g. transfer without an account.
 */
export function bangunMetode(kanal: Kanal[], g: Pick<TagihanBayar, "nomor" | "nominal" | "no_va" | "nama_va" | "bank_va"> | null, klaimAktif = true): Metode[] {
  const out: Metode[] = [];
  const nominal = g ? Number(g.nominal) : null;
  for (const k of kanal) {
    if (k.jenis === "transfer_manual") {
      if (!k.nomor_rekening?.trim()) continue; // empty rekening: never show an empty account (plan §4)
      out.push({
        kode: k.kode, jenis: "transfer", nama: k.nama, nominal,
        detail: [
          ...(k.nama_bank ? [{ label: "Bank", nilai: k.nama_bank, salin: false }] : []),
          { label: "No. rekening", nilai: k.nomor_rekening.replace(/\s/g, ""), salin: true },
          ...(k.nama_rekening ? [{ label: "a.n.", nilai: k.nama_rekening, salin: false }] : []),
        ],
        catatan: CATATAN_TRANSFER, langkah: [], tautan_bayar: null,
        bukti: klaimAktif ? { wajib: true, tipe: ATURAN_BUKTI.tipe, maks_kb: ATURAN_BUKTI.maks_kb, isian: ISIAN_BUKTI } : null,
      });
    } else if (k.jenis === "tunai") {
      out.push({
        kode: k.kode, jenis: "tunai", nama: k.nama, nominal,
        detail: g ? [{ label: "Nomor tagihan", nilai: g.nomor, salin: true, utama: true }] : [],
        catatan: CATATAN_TUNAI, langkah: [], tautan_bayar: null, bukti: null,
      });
    } else if (k.jenis === "va" && (k.kode === "bca_va" || !k.metode_gateway)) {
      // Fixed per-patient VA (bca_va, the number stored on the registration). Without a VA number there is nothing to show.
      if (!g?.no_va) continue;
      out.push({
        kode: k.kode, jenis: "va", nama: k.nama, nominal,
        detail: [
          { label: "Bank", nilai: k.nama_bank ?? g.bank_va ?? "BCA", salin: false },
          { label: "No. VA", nilai: g.no_va, salin: true, utama: true },
          ...(g.nama_va ? [{ label: "a.n.", nilai: g.nama_va, salin: false }] : []),
        ],
        catatan: null, langkah: k.langkah, tautan_bayar: null, bukti: null,
      });
    }
    // Gateway methods (metode_gateway set) need a checkout per bill; they are hidden until a hosted page (tautan_bayar) is wired.
  }
  return out;
}

type KlaimBaris = { tagihan_id: number; nomor: string; status: string; nama_pengirim: string | null; tanggal_transfer: string; dikirim_pada: string; alasan_penolakan: string | null; sumber: string };
type LunasBaris = { tagihan_id: number; tanggal_konfirmasi: string; jenis_kanal: string | null };

const fmtWaktu = (iso: string) =>
  new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)).replace(/\./g, ":");
const fmtTanggal = (d: string) => new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** Status, server-written status text and payability for one bill. */
export function statusBayar(g: TagihanBayar, klaim: KlaimBaris | undefined, lunas: LunasBaris | undefined): Pick<Pembayaran, "status" | "dapat_dibayar" | "pesan_status"> {
  const aktif = (g.status_pendaftaran ?? "aktif") === "aktif";
  if (g.status === "lunas") {
    const waktu = lunas ? ` ${fmtWaktu(lunas.tanggal_konfirmasi)}` : "";
    return { status: "lunas", dapat_dibayar: false, pesan_status: { nada: "sukses", teks: `Lunas. Dikonfirmasi tim keuangan${waktu}${lunas?.jenis_kanal === "tunai" ? ", bayar tunai di kasir" : ""}.` } };
  }
  if (klaim?.status === "menunggu_konfirmasi") {
    const teks = klaim.sumber === "kasir"
      ? "Menunggu konfirmasi keuangan. Pembayaran tunai di kasir sudah tercatat. Status berubah setelah dikonfirmasi."
        : `Menunggu konfirmasi keuangan. Bukti transfer${klaim.nama_pengirim ? ` a.n. ${klaim.nama_pengirim}` : ""} sudah terkirim. Status berubah setelah dikonfirmasi.`;
    return { status: "menunggu_konfirmasi", dapat_dibayar: false, pesan_status: { nada: "info", teks } };
  }
  if (klaim?.status === "ditolak") {
    const lanjut = klaim.sumber === "kasir" ? "Hubungi kasir RS untuk pembayaran tunai Anda." : "Silakan transfer atau unggah ulang bukti yang benar.";
    return { status: "ditolak", dapat_dibayar: aktif, pesan_status: { nada: "bahaya", teks: `Bukti ditolak tim keuangan. Alasan: ${klaim.alasan_penolakan ?? "-"}. ${lanjut}` } };
  }
  if (klaim?.status === "dikonfirmasi") {
    // The money was booked (saldo grew) but the bill is still open: a partial payment recorded as an extra deposit, or a correction.
    return { status: g.status_tampil === "lewat_jatuh_tempo" ? "lewat_jatuh_tempo" : "belum_dibayar", dapat_dibayar: aktif, pesan_status: { nada: "info", teks: "Pembayaran Anda sudah tercatat sebagai setoran, tetapi tagihan ini belum lunas karena nominalnya belum sesuai atau pembayarannya dikoreksi. Hubungi tim keuangan untuk rincian." } };
  }
  if (g.status_tampil === "lewat_jatuh_tempo") {
    return { status: "lewat_jatuh_tempo", dapat_dibayar: aktif, pesan_status: { nada: "bahaya", teks: `Tagihan lewat jatuh tempo ${fmtTanggal(g.jatuh_tempo)}. Belum ada pembayaran untuk tagihan ini.` } };
  }
  return { status: "belum_dibayar", dapat_dibayar: aktif, pesan_status: { nada: "info", teks: "Belum ada pembayaran untuk tagihan ini." } };
}

/** `pembayaran` blocks for several bills of one patient, keyed by bill id (three queries regardless of the number of bills). */
export async function pembayaranUntuk(tagihan: TagihanBayar[]): Promise<Map<number, Pembayaran>> {
  const hasil = new Map<number, Pembayaran>();
  if (!tagihan.length) return hasil;
  const ids = tagihan.map((g) => g.id);
  const [kanal, klaim, lunas, cfg] = await Promise.all([
    kanalAktif(),
    pool.query(
      `SELECT DISTINCT ON (k.tagihan_id) k.tagihan_id, k.nomor, k.status, k.nama_pengirim, k.tanggal_transfer, k.dikirim_pada, k.alasan_penolakan, k.sumber
       FROM klaim_pembayaran k WHERE k.tagihan_id = ANY($1) AND k.status <> 'dibatalkan' ORDER BY k.tagihan_id, k.id DESC`, [ids]),
    pool.query(
      `SELECT DISTINCT ON (t.tagihan_id) t.tagihan_id, t.tanggal_konfirmasi, kp.jenis AS jenis_kanal
       FROM transaksi t LEFT JOIN kanal_pembayaran kp ON kp.id = t.kanal_id
       WHERE t.tagihan_id = ANY($1) AND t.nominal_transaksi > 0 ORDER BY t.tagihan_id, t.id DESC`, [ids]),
    konfig(),
  ]);
  // Feature off: no proof form, and old claims no longer drive the status text.
  const klaimMap = new Map((cfg.klaimAktif ? (klaim.rows as KlaimBaris[]) : []).map((k) => [Number(k.tagihan_id), k]));
  const lunasMap = new Map((lunas.rows as LunasBaris[]).map((l) => [Number(l.tagihan_id), l]));
  for (const g of tagihan) {
    const k = klaimMap.get(g.id);
    hasil.set(g.id, {
      ...statusBayar(g, k, lunasMap.get(g.id)),
      metode: bangunMetode(kanal, g, cfg.klaimAktif),
      klaim_terakhir: k ? { id_klaim: k.nomor, status: k.status, nama_pengirim: k.nama_pengirim, tanggal_transfer: k.tanggal_transfer, dikirim_pada: k.dikirim_pada, alasan_penolakan: k.alasan_penolakan } : null,
    });
  }
  return hasil;
}
