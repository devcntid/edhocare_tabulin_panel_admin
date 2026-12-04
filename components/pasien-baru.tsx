"use client";
import { useState } from "react";
import { Field, FormDialog } from "@/components/form-dialog";
import { input } from "@/components/ui";
import { useApi } from "@/components/use-api";

/** Adds a patient (No. RM, name, phone) from the Pasien page. */
export function PasienBaru() {
  const api = useApi();
  const kosong = { no_rm: "", nama: "", no_hp: "" };
  const [v, setV] = useState(kosong);
  const galat = (k: string) => api.fields[k] && <span className="text-xs font-normal text-red-600">{api.fields[k]}</span>;
  return (
    <FormDialog tombol="+ Pasien baru" judul="Tambah pasien" desc="Isi sesuai data pasien di rumah sakit. Setelah disimpan, pasien bisa dipilih di Pendaftaran baru." simpan="Simpan"
      busy={api.busy} galat={api.error && !Object.keys(api.fields).length ? api.error : null} onBatal={() => { setV(kosong); api.setError(null); }}
      onSubmit={async () => {
        const ok = await api.call("/api/pasien", v);
        if (ok) setV(kosong);
        return ok;
      }}>
      <Field label="No. RM">
        <input className={input} required maxLength={30} value={v.no_rm} onChange={(e) => setV({ ...v, no_rm: e.target.value })} />
        {galat("no_rm")}
      </Field>
      <Field label="Nama pasien">
        <input className={input} required maxLength={80} value={v.nama} onChange={(e) => setV({ ...v, nama: e.target.value })} />
        {galat("nama")}
      </Field>
      <Field label="No. HP (opsional)" hint="10 sampai 13 digit angka, contoh 081234567890. Boleh dikosongkan; bisa diisi saat pendaftaran.">
        <input className={input} inputMode="tel" maxLength={30} value={v.no_hp} onChange={(e) => setV({ ...v, no_hp: e.target.value })} />
        {galat("no_hp")}
      </Field>
    </FormDialog>
  );
}
