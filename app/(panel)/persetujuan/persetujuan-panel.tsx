"use client";
import { useState } from "react";
import { Field } from "@/components/form-dialog";
import { btnPrimary, btnSecondary, card, input } from "@/components/ui";
import { useApi } from "@/components/use-api";

/** Mirrors the app's Persetujuan box (RegisterScreen): plain paragraphs, no numbering or formatting, scrollable, 14px / 20px line height. */
function PratinjauApp({ paragraf }: { paragraf: string[] }) {
  return (
    <div>
      <p className="mb-1 text-xs text-[#666]">Tampilan di aplikasi pasien (langkah Persetujuan)</p>
      <div className="h-[240px] max-w-[360px] space-y-[10px] overflow-y-auto rounded-xl border border-[#e5e7eb] bg-[#F9FAFB] p-3 text-[14px] leading-5 text-[#111]">
        {paragraf.length ? paragraf.map((p, i) => <p key={i}>{p}</p>) : <p className="text-[#999]">Belum ada paragraf.</p>}
      </div>
      <p className="mt-1 text-xs text-[#666]">Teks tampil persis seperti diketik. Format (tebal, miring, daftar, tautan) tidak didukung; pindah baris di aplikasi mengikuti lebar layar HP.</p>
    </div>
  );
}

/** View / edit the consent text. Paragraphs are separated by a blank line; saving needs a catatan and creates the next version. */
export function PersetujuanPanel({ versi, awal, bisa }: { versi: string; awal: string[]; bisa: boolean }) {
  const api = useApi();
  const [edit, setEdit] = useState(false);
  const [teks, setTeks] = useState(awal.join("\n\n"));
  const [catatan, setCatatan] = useState("");
  const paragraf = teks.split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
  const batal = () => { setEdit(false); setTeks(awal.join("\n\n")); setCatatan(""); api.setError(null); };
  return (
    <section className={`${card} max-w-3xl space-y-4`}>
      <p className="text-xs text-[#666]">Versi aktif: <b className="text-[#111]">{versi}</b></p>
      {!edit ? (
        <>
          <PratinjauApp paragraf={awal} />
          {bisa && <button type="button" className={btnPrimary} onClick={() => setEdit(true)}>Ubah teks persetujuan</button>}
        </>
      ) : (
        <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); if (await api.call("/api/persetujuan", { paragraf, catatan }, "PATCH")) { setEdit(false); setCatatan(""); } }}>
          <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
            Mode ubah. Belum tersimpan sampai <b>Simpan</b>. Setelah disimpan, versi naik dan teks baru langsung tampil di aplikasi pasien.
          </p>
          <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
            <Field label="Teks persetujuan" hint={`Teks biasa. Pisahkan paragraf dengan satu baris kosong; Enter tunggal digabung menjadi spasi. ${paragraf.length} paragraf.`}>
              <textarea className={`${input} min-h-[320px] leading-relaxed`} required value={teks} onChange={(e) => setTeks(e.target.value)} />
            </Field>
            <PratinjauApp paragraf={paragraf} />
          </div>
          <Field label="Catatan (wajib)" hint="Alasan perubahan, misalnya nomor surat persetujuan legal. Disimpan di riwayat.">
            <input className={input} required maxLength={500} value={catatan} onChange={(e) => setCatatan(e.target.value)} />
          </Field>
          {api.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{api.error} {Object.values(api.fields).join(" ")}</p>}
          <div className="flex gap-2">
            <button className={btnPrimary} disabled={api.busy || !paragraf.length}>{api.busy ? "Menyimpan…" : "Simpan versi baru"}</button>
            <button type="button" className={btnSecondary} disabled={api.busy} onClick={batal}>Batal</button>
          </div>
        </form>
      )}
    </section>
  );
}
