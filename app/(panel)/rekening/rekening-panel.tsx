"use client";
import { useState } from "react";
import { Field } from "@/components/form-dialog";
import { btnPrimary, btnSecondary, card, input } from "@/components/ui";
import { useApi } from "@/components/use-api";

type Rek = { nama_bank: string; nomor_rekening: string; nama_rekening: string };

/** View / edit the destination account. Editing needs a catatan (why it changed); the change is kept in the audit log. */
export function RekeningPanel({ awal, bisa }: { awal: Rek; bisa: boolean }) {
  const api = useApi();
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(awal);
  const [catatan, setCatatan] = useState("");
  const batal = () => { setEdit(false); setV(awal); setCatatan(""); api.setError(null); };
  const set = (k: keyof Rek) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: k === "nomor_rekening" ? e.target.value.replace(/\D/g, "") : e.target.value });
  return (
    <section className={`${card} max-w-2xl space-y-4`}>
      {!edit ? (
        <>
          <dl className="grid gap-3 text-[13px] sm:grid-cols-3">
            <div><dt className="text-xs text-[#666]">Bank</dt><dd className="font-semibold">{awal.nama_bank || "-"}</dd></div>
            <div><dt className="text-xs text-[#666]">Nomor rekening</dt><dd className="font-semibold tabular-nums">{awal.nomor_rekening || "Belum diisi"}</dd></div>
            <div><dt className="text-xs text-[#666]">Atas nama</dt><dd className="font-semibold">{awal.nama_rekening || "-"}</dd></div>
          </dl>
          {bisa && <button type="button" className={btnPrimary} onClick={() => setEdit(true)}>Ubah rekening</button>}
        </>
      ) : (
        <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); if (await api.call("/api/rekening", { ...v, catatan }, "PATCH")) { setEdit(false); setCatatan(""); } }}>
          <Field label="Bank"><input className={input} required maxLength={60} value={v.nama_bank} onChange={set("nama_bank")} /></Field>
          <Field label="Nomor rekening" hint="6 sampai 20 digit angka."><input className={input} required inputMode="numeric" pattern="[0-9]{6,20}" value={v.nomor_rekening} onChange={set("nomor_rekening")} /></Field>
          <Field label="Atas nama"><input className={input} required maxLength={80} value={v.nama_rekening} onChange={set("nama_rekening")} /></Field>
          <Field label="Catatan (wajib)" hint="Alasan perubahan, disimpan di riwayat."><input className={input} required maxLength={500} value={catatan} onChange={(e) => setCatatan(e.target.value)} /></Field>
          {api.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{api.error} {Object.values(api.fields).join(" ")}</p>}
          <div className="flex gap-2">
            <button className={btnPrimary} disabled={api.busy}>{api.busy ? "Menyimpan…" : "Simpan"}</button>
            <button type="button" className={btnSecondary} disabled={api.busy} onClick={batal}>Batal</button>
          </div>
        </form>
      )}
    </section>
  );
}
