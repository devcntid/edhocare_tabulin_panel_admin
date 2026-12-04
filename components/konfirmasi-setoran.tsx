"use client";
import { useState } from "react";
import { Field, FormDialog, InputRp } from "@/components/form-dialog";
import { input } from "@/components/ui";
import { useApi } from "@/components/use-api";
import { fmtRp } from "@/lib/format";

export type TagihanTerbuka = { id: number; nomor: string; nominal: number };

/**
 * Manual deposit confirmation (finance): a manual bank transfer or cash payment that has been checked. Used on the registration detail page and as a
 * shortcut on the bills list (`awal` preselects the bill and its nominal) and on a patient's payment claim (`awalTanggal`). An optional proof (JPG, PNG)
 * can be attached for patients who sent it over WhatsApp or came to the cashier. Rules (date <= today, under-payment) are enforced by konfirmasi_setoran.
 */
export function KonfirmasiSetoran({ id, tagihan, metode, tanggalMaks, awal, awalNominal, awalTanggal, gaya = "utama", tombol = "Konfirmasi setoran manual" }: {
  id: number;
  tagihan: TagihanTerbuka[];
  /** Active non-VA methods finance can pick. */
  metode: { id: number; nama: string }[];
  /** Latest allowed payment date: today (D2). */
  tanggalMaks: string;
  /** Bill id preselected when the dialog opens. */
  awal?: number;
  /** Nominal preselected instead of the bill's own (a claim's reported amount). */
  awalNominal?: number;
  /** Transfer date preselected when it is allowed (a claim's reported date). */
  awalTanggal?: string;
  gaya?: "utama" | "baris";
  tombol?: string;
}) {
  const api = useApi();
  const nominalAwal = String(awalNominal ?? tagihan.find((t) => t.id === awal)?.nominal ?? "");
  const tanggalAwal = awalTanggal && awalTanggal <= tanggalMaks ? awalTanggal : "";
  const [tanggal, setTanggal] = useState(tanggalAwal);
  const [bukti, setBukti] = useState<File | null>(null);
  const [kanalId, setKanalId] = useState("");
  const [tagihanId, setTagihanId] = useState(awal ? String(awal) : "");
  const [nominal, setNominal] = useState(nominalAwal);
  const reset = () => { setTanggal(tanggalAwal); setBukti(null); setKanalId(""); setTagihanId(awal ? String(awal) : ""); setNominal(nominalAwal); };
  const pilih = (v: string) => { setTagihanId(v); const t = tagihan.find((x) => String(x.id) === v); if (t) setNominal(String(t.nominal)); };
  return (
    <FormDialog gaya={gaya} tombol={tombol} judul="Konfirmasi setoran manual" desc="Setoran transfer bank manual atau tunai yang sudah dicek. Saldo bertambah dan tagihan terkait lunas." simpan="Konfirmasi"
      busy={api.busy} galat={api.error ? `${api.error} ${Object.values(api.fields).join(" ")}` : null} onBatal={reset}
      onSubmit={async () => {
        const form = new FormData();
        form.set("tanggal_bayar", tanggal);
        form.set("nominal", nominal);
        if (tagihanId) form.set("tagihan_id", tagihanId);
        form.set("kanal_id", kanalId);
        if (bukti) form.set("bukti", bukti);
        const ok = await api.call(`/api/pendaftaran/${id}/setoran`, form);
        if (ok) reset();
        return ok;
      }}>
      <Field label="Metode">
        <select className={input} required value={kanalId} onChange={(e) => setKanalId(e.target.value)}>
          <option value="">Pilih metode…</option>
          {metode.map((m) => <option key={m.id} value={m.id}>{m.nama}</option>)}
        </select>
      </Field>
      <Field label="Tanggal bayar" hint="Tanggal uang masuk sesuai mutasi rekening atau kuitansi kasir (hari ini atau sebelumnya).">
        <input className={input} type="date" required max={tanggalMaks} value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
      </Field>
      <Field label="Untuk tagihan" hint="Nominal tidak boleh kurang dari nominal tagihan. Pembayaran yang kurang dari tagihan dicatat sebagai setoran tambahan (tanpa tagihan): saldo bertambah, tagihan tetap belum lunas.">
        <select className={input} value={tagihanId} onChange={(e) => pilih(e.target.value)}>
          <option value="">Setoran tambahan (tanpa tagihan)</option>
          {tagihan.map((t) => <option key={t.id} value={t.id}>{t.nomor} · {fmtRp(t.nominal)}</option>)}
        </select>
      </Field>
      <Field label="Nominal"><InputRp required value={nominal} onChange={setNominal} /></Field>
      <Field label="Bukti transfer (opsional)" hint="Gambar JPG atau PNG, maksimal 2 MB. Untuk pasien yang mengirim bukti lewat WA atau datang ke kasir.">
        <input className={input} type="file" accept="image/jpeg,image/png" onChange={(e) => setBukti(e.target.files?.[0] ?? null)} />
      </Field>
    </FormDialog>
  );
}
