"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BuktiViewer, type InfoBukti } from "@/components/bukti-viewer";
import { Field, FormDialog } from "@/components/form-dialog";
import { toast } from "@/components/toast";
import { input } from "@/components/ui";
import { useApi } from "@/components/use-api";
import { fmtRp } from "@/lib/format";

export type MetodeManual = { id: number; nama: string; jenis?: string };
type TagihanRingkas = { id: number; nomor: string; nominal: number };

const galatDari = (api: { error: string | null; fields: Record<string, string> }) => (api.error ? `${api.error} ${Object.values(api.fields).join(" ")}`.trim() : null);

/** Tandai lunas one bill (D2: payment date today or earlier). With a proof attached, the proof is shown large inside the dialog. */
export function TandaiLunas({ tagihan, metode, hariIni, bukti, gaya = "baris" }: {
  tagihan: TagihanRingkas; metode: MetodeManual[]; hariIni: string; bukti?: InfoBukti | null; gaya?: "utama" | "baris";
}) {
  const api = useApi();
  const awalMetode = () => String((bukti?.sumber === "kasir" ? metode.find((m) => m.jenis === "tunai") : metode.find((m) => m.jenis === "transfer_manual"))?.id ?? "");
  const [kanalId, setKanalId] = useState(awalMetode);
  const [tanggal, setTanggal] = useState(bukti?.tanggalTransfer && bukti.tanggalTransfer <= hariIni ? bukti.tanggalTransfer : hariIni);
  const reset = () => { setKanalId(awalMetode()); setTanggal(bukti?.tanggalTransfer && bukti.tanggalTransfer <= hariIni ? bukti.tanggalTransfer : hariIni); };
  return (
    <FormDialog gaya={gaya} tombol="Tandai lunas" judul="Konfirmasi setoran manual" desc={`Tagihan ${tagihan.nomor} ditandai lunas dan saldo pasien bertambah.`} simpan="Konfirmasi"
      busy={api.busy} galat={galatDari(api)} onBatal={reset}
      onSubmit={() => api.call(`/api/tagihan/${tagihan.id}/lunas`, { kanal_id: Number(kanalId), tanggal_bayar: tanggal })}>
      <Field label="Metode">
        <select className={input} required value={kanalId} onChange={(e) => setKanalId(e.target.value)}>
          <option value="">Pilih metode…</option>
          {metode.map((m) => <option key={m.id} value={m.id}>{m.nama}</option>)}
        </select>
      </Field>
      <Field label="Tanggal bayar" hint="Tanggal uang masuk sesuai mutasi rekening atau kuitansi kasir.">
        <input className={input} type="date" required max={hariIni} value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-4 text-[13px]">
        <div><div className="font-semibold">Untuk tagihan</div><div className="mt-1.5">{tagihan.nomor}</div></div>
        <div><div className="font-semibold">Nominal</div><div className="mt-1.5 tabular-nums">{fmtRp(tagihan.nominal)}</div><div className="text-xs text-[#777]">Nominal sama dengan tagihan.</div></div>
      </div>
      {bukti && (
        <div className="grid gap-1.5 text-[13px]">
          <div className="font-semibold">Bukti terlampir</div>
          <BuktiViewer info={bukti} ukuran="sedang" />
        </div>
      )}
    </FormDialog>
  );
}

export const ALASAN_CEPAT = ["Nominal tidak sesuai tagihan", "Foto bukti tidak terbaca", "Rekening tujuan tidak sesuai", "Dana belum masuk di mutasi"];

/** Reject a pending proof. The reason is shown in the patient app so they can resend; quick-reason chips only fill the text. */
export function TolakBukti({ klaimId, nomorTagihan }: { klaimId: number; nomorTagihan: string }) {
  const api = useApi();
  const [alasan, setAlasan] = useState("");
  return (
    <FormDialog gaya="baris" tombol="Tolak" judul={`Tolak bukti ${nomorTagihan}`} desc="Alasan tampil di aplikasi pasien supaya bisa mengirim ulang." simpan="Tolak bukti"
      busy={api.busy} galat={galatDari(api)} onBatal={() => setAlasan("")}
      onSubmit={() => api.call(`/api/klaim/${klaimId}/tolak`, { alasan })}>
      <div className="flex flex-wrap gap-2">
        {ALASAN_CEPAT.map((a) => (
          <button key={a} type="button" aria-pressed={alasan === a}
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${alasan === a ? "border-[var(--primary)] bg-[#eef6fb] text-[var(--primary)]" : "border-[#cfdde8] text-[#40505c] hover:bg-[#f4f6f7]"}`}
            onClick={() => setAlasan(a)}>{a}</button>
        ))}
      </div>
      <Field label="Alasan (wajib)">
        <textarea className="w-full p-3 text-[13px]" rows={3} required maxLength={500} value={alasan} onChange={(e) => setAlasan(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

const MAKS_BYTE = 150 * 1024;

/** Browser-side compression (as in the MVP demo): longest side 1280 px, JPEG quality 0.8 down to 0.4, then smaller until ≤150 KB. Re-encoding drops EXIF. */
export async function kecilkanFoto(file: File): Promise<File> {
  const bmp = await createImageBitmap(file);
  let sisi = Math.min(1280, Math.max(bmp.width, bmp.height));
  let hasil: Blob | null = null;
  while (sisi >= 320) {
    const skala = sisi / Math.max(bmp.width, bmp.height);
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * skala);
    c.height = Math.round(bmp.height * skala);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    for (const q of [0.8, 0.7, 0.6, 0.5, 0.4]) {
      hasil = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", q));
      if (hasil && hasil.size <= MAKS_BYTE) return new File([hasil], "bukti.jpg", { type: "image/jpeg" });
    }
    sisi = Math.floor(sisi * 0.8);
  }
  if (!hasil) throw new Error("Foto tidak dapat diproses.");
  return new File([hasil], "bukti.jpg", { type: "image/jpeg" });
}

/** Input bukti for a patient who sent the proof by WhatsApp or paid cash at the cashier. Same server rules as the app upload (E-13). */
export function InputBukti({ tagihan, hariIni }: { tagihan: TagihanRingkas; hariIni: string }) {
  const router = useRouter();
  const [sumber, setSumber] = useState<"whatsapp" | "kasir">("whatsapp");
  const [foto, setFoto] = useState<File | null>(null);
  const [pratinjau, setPratinjau] = useState<string | null>(null);
  const [nama, setNama] = useState("");
  const [tanggal, setTanggal] = useState(hariIni);
  const [catatan, setCatatan] = useState("");
  const [busy, setBusy] = useState(false);
  const [galat, setGalat] = useState<string | null>(null);
  const reset = () => { setSumber("whatsapp"); setFoto(null); if (pratinjau) URL.revokeObjectURL(pratinjau); setPratinjau(null); setNama(""); setTanggal(hariIni); setCatatan(""); setGalat(null); };

  const pilihFoto = async (f: File | undefined) => {
    setGalat(null);
    if (!f) return;
    try {
      const kecil = await kecilkanFoto(f);
      setFoto(kecil);
      if (pratinjau) URL.revokeObjectURL(pratinjau);
      setPratinjau(URL.createObjectURL(kecil));
    } catch {
      setGalat("Foto tidak dapat dibaca. Pilih berkas JPG atau PNG.");
    }
  };

  const kirim = async () => {
    setBusy(true);
    setGalat(null);
    try {
      const fd = new FormData();
      fd.set("sumber", sumber);
      fd.set("tanggal_transfer", tanggal);
      if (sumber === "whatsapp") fd.set("nama_pengirim", nama);
      if (catatan.trim()) fd.set("catatan", catatan.trim());
      if (sumber === "whatsapp" && foto) fd.set("file_bukti", foto);
      const res = await fetch(`/api/tagihan/${tagihan.id}/bukti`, { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGalat(`${json?.error?.message ?? "Terjadi kesalahan."} ${Object.values(json?.error?.fields ?? {}).join(" ")}`.trim());
        return false;
      }
      router.refresh();
      toast("Bukti tersimpan dan masuk antrean konfirmasi.");
      reset();
      return true;
    } catch {
      setGalat("Tidak dapat menghubungi server.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog gaya="baris" tombol="Input bukti" judul={`Input bukti ${tagihan.nomor}`} desc="Untuk pasien yang mengirim bukti lewat WhatsApp atau membayar tunai di kasir." simpan="Simpan bukti"
      busy={busy} galat={galat} onBatal={reset} onSubmit={kirim}>
      <fieldset className="grid gap-2 text-[13px]">
        <legend className="mb-1.5 font-semibold">Sumber</legend>
        <label className="flex items-center gap-2"><input type="radio" name="sumber" checked={sumber === "whatsapp"} onChange={() => setSumber("whatsapp")} />Kiriman WhatsApp</label>
        <label className="flex items-center gap-2"><input type="radio" name="sumber" checked={sumber === "kasir"} onChange={() => setSumber("kasir")} />Tunai di kasir</label>
      </fieldset>
      {sumber === "whatsapp" && (
        <>
          <Field label="Foto bukti transfer" hint="JPG atau PNG. Dikecilkan otomatis sebelum disimpan.">
            <input className="text-[13px]" type="file" accept="image/jpeg,image/png" required={!foto} onChange={(e) => pilihFoto(e.target.files?.[0])} />
          </Field>
          {/* eslint-disable-next-line @next/next/no-img-element -- local preview (blob URL) */}
          {pratinjau && <img src={pratinjau} alt="Pratinjau bukti" className="max-h-48 rounded-lg border border-[#d5e2ec] object-contain" />}
          <Field label="Nama pengirim"><input className={input} required maxLength={100} value={nama} onChange={(e) => setNama(e.target.value)} /></Field>
        </>
      )}
      <Field label={sumber === "kasir" ? "Tanggal bayar" : "Tanggal transfer"}>
        <input className={input} type="date" required max={hariIni} value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
      </Field>
      <Field label="Catatan (opsional)">
        <input className={input} maxLength={500} value={catatan} onChange={(e) => setCatatan(e.target.value)} placeholder={sumber === "kasir" ? "Nomor kuitansi kasir" : "Dikirim ke nomor WhatsApp RS"} />
      </Field>
    </FormDialog>
  );
}
