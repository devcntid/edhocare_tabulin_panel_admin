"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/form-dialog";
import { SelectCari } from "@/components/select-cari";
import { toast } from "@/components/toast";
import { btnPrimary, input } from "@/components/ui";
import { fmtRp } from "@/lib/format";
import type { OpsiHarga, OpsiPasien } from "@/lib/services/pendaftaran";

type Opsi = { persetujuan: { versi: string; paragraf: string[] }; faskes: { id: number; nama: string }[]; cara: OpsiHarga[]; kelas: (OpsiHarga & { tier: string; setoran_min_bulanan: number })[]; pasien: OpsiPasien[] };
const baca = "bg-[#f4f5f7] text-[#555]";

/** Registration by staff: type the No. RM. A known patient shows the stored name (read-only) and phone (editable only when missing); an unknown No. RM creates the patient from the typed name and phone. Total = harga cara + harga kelas at the chosen faskes. */
export function BaruForm({ opsi, hariIni }: { opsi: Opsi; hariIni: string }) {
  const router = useRouter();
  const [v, setV] = useState({ no_rm: "", nama: "", no_hp: "", faskes_id: "", cara: "", kelas: "", jenis_rencana: "minimum", hpht: "", setuju: false });
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const rm = v.no_rm.trim();
  const pasien = opsi.pasien.find((p) => p.no_rm === rm);
  const faskesId = Number(v.faskes_id);
  const cara = opsi.cara.find((c) => c.nama === v.cara);
  const kelas = opsi.kelas.find((k) => k.nama === v.kelas);
  const hCara = cara?.harga[faskesId];
  const hKelas = kelas?.harga[faskesId];
  const total = hCara != null && hKelas != null ? hCara + hKelas : null;
  const perluHp = !pasien?.no_hp;
  const lengkap = rm && (pasien || v.nama.trim()) && (!perluHp || v.no_hp.trim()) && v.hpht && v.setuju && total != null && !pasien?.berjalan;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (total == null) return;
    setBusy(true);
    setError(null);
    setFields({});
    const res = await fetch("/api/pendaftaran", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ no_rm: rm, nama: pasien ? undefined : v.nama, no_hp: perluHp ? v.no_hp : undefined, faskes_id: v.faskes_id, cara_persalinan: v.cara, kelas_kamar: v.kelas, jenis_rencana: v.jenis_rencana, hpht: v.hpht, persetujuan_disetujui: v.setuju, versi_persetujuan: opsi.persetujuan.versi }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      toast("Pendaftaran berhasil dibuat.");
      router.push(`/pendaftaran/${json.data.id}`);
      router.refresh();
      return;
    }
    setError(json?.error?.message ?? "Gagal menyimpan.");
    setFields(json?.error?.fields ?? {});
    setBusy(false);
  }
  const galat = (k: string) => fields[k] && <span className="text-xs font-normal text-red-600">{fields[k]}</span>;

  return (
    <form onSubmit={submit} className="space-y-5 rounded-2xl border border-[#e1eaf2] bg-white p-6">
      <fieldset className="grid gap-4">
        <legend className="mb-1 text-sm font-bold">Pasien</legend>
        <Field label="No. RM" hint="Pasien yang sudah ada di sistem dikenali otomatis. No. RM baru membuat data pasien baru.">
          <input className={input} required maxLength={30} value={v.no_rm} onChange={(e) => setV({ ...v, no_rm: e.target.value })} placeholder="Contoh: 00-12-34-56" />
          {galat("no_rm")}
        </Field>
        <p role="note" className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-900">Pastikan No. RM sudah benar (cocokkan dengan kartu pasien). No. RM yang salah dapat menampilkan data ini ke pasien lain.</p>
        {pasien?.berjalan && <p role="alert" className="text-[13px] text-red-600">Pasien ini sudah punya pendaftaran berjalan.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nama pasien" hint={pasien ? "Dari data pasien, tidak dapat diubah." : "Pasien baru: isi sesuai kartu pasien."}>
            {pasien
              ? <input className={`${input} ${baca}`} readOnly tabIndex={-1} value={pasien.nama} />
              : <input className={input} maxLength={80} value={v.nama} onChange={(e) => setV({ ...v, nama: e.target.value })} />}
            {galat("nama")}
          </Field>
          <Field label="No. HP" hint={perluHp ? "10 sampai 13 digit. Disimpan ke data pasien dan pendaftaran." : "Dari data pasien, tidak dapat diubah."}>
            {perluHp
              ? <input className={input} inputMode="tel" maxLength={20} value={v.no_hp} onChange={(e) => setV({ ...v, no_hp: e.target.value })} placeholder="08xxxxxxxxxx" />
              : <input className={`${input} ${baca}`} readOnly tabIndex={-1} value={pasien!.no_hp ?? ""} />}
            {galat("no_hp")}
          </Field>
        </div>
      </fieldset>

      <fieldset className="grid gap-4">
        <legend className="mb-1 text-sm font-bold">Paket dan harga</legend>
        <Field label="Faskes">
          <SelectCari ariaLabel="Faskes" placeholder="Cari dan pilih faskes…" value={v.faskes_id} onChange={(x) => setV({ ...v, faskes_id: x })}
            opsi={opsi.faskes.map((f) => ({ value: String(f.id), label: f.nama }))} />
          {galat("faskes_id")}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Cara persalinan">
            <SelectCari ariaLabel="Cara persalinan" placeholder="Cari dan pilih cara persalinan…" value={v.cara} onChange={(x) => setV({ ...v, cara: x })}
              opsi={opsi.cara.map((c) => ({ value: c.nama, label: c.nama, sub: faskesId && c.harga[faskesId] ? fmtRp(c.harga[faskesId]) : undefined }))} />
          </Field>
          <Field label="Kelas kamar">
            <SelectCari ariaLabel="Kelas kamar" placeholder="Cari dan pilih kelas kamar…" value={v.kelas} onChange={(x) => setV({ ...v, kelas: x })}
              opsi={opsi.kelas.map((k) => ({ value: k.nama, label: k.nama, sub: faskesId && k.harga[faskesId] ? fmtRp(k.harga[faskesId]) : undefined }))} />
            {galat("kelas_kamar")}
          </Field>
        </div>
        {total != null && kelas && (
          <dl className="grid gap-1 rounded-lg bg-[#f4f5f7] px-3 py-2 text-[13px]">
            <div className="flex justify-between"><dt>Cara persalinan ({v.cara})</dt><dd className="tabular-nums">{fmtRp(hCara!)}</dd></div>
            <div className="flex justify-between"><dt>Kelas kamar ({v.kelas})</dt><dd className="tabular-nums">{fmtRp(hKelas!)}</dd></div>
            <div className="flex justify-between border-t border-[#cfdde8] pt-1 font-bold"><dt>Total biaya</dt><dd className="tabular-nums">{fmtRp(total)}</dd></div>
            <p className="pt-1 text-xs text-[#666]">{kelas.tier} · setoran minimum {fmtRp(kelas.setoran_min_bulanan)}/bulan. Sisa biaya dilunasi di akhir memakai saldo tabungan.</p>
          </dl>
        )}
        {v.faskes_id && v.cara && v.kelas && total == null && <p className="text-[13px] text-red-600">Harga belum diatur untuk pilihan ini.</p>}
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-bold">Kehamilan dan rencana setoran</legend>
        <Field label="HPHT"><input className={input} type="date" required max={hariIni} value={v.hpht} onChange={(e) => setV({ ...v, hpht: e.target.value })} />{galat("hpht")}</Field>
        <Field label="Rencana setoran" hint="Sama seperti di aplikasi: minimum = setoran minimum paket tiap bulan; disarankan = dihitung agar target tercapai tepat waktu.">
          <select className={input} value={v.jenis_rencana} onChange={(e) => setV({ ...v, jenis_rencana: e.target.value })}>
            <option value="minimum">Minimum</option>
            <option value="disarankan">Disarankan</option>
          </select>
          {galat("jenis_rencana")}
        </Field>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-bold">Persetujuan pasien (teks versi {opsi.persetujuan.versi})</legend>
        <div className="max-h-48 space-y-2 overflow-y-auto rounded-lg bg-[#f4f5f7] px-3 py-2 text-[13px]">
          {opsi.persetujuan.paragraf.map((t, i) => <p key={i}>{t}</p>)}
        </div>
        <label className="flex items-start gap-2 text-[13px] font-semibold">
          <input type="checkbox" className="mt-0.5" checked={v.setuju} onChange={(e) => setV({ ...v, setuju: e.target.checked })} />
          <span>Pasien sudah membaca dan menyetujui teks versi {opsi.persetujuan.versi}</span>
        </label>
        {galat("persetujuan_disetujui")}
      </fieldset>
      <p className="text-[13px] text-[#666]">DP dihitung otomatis. Pendaftaran baru berstatus menunggu verifikasi; setelah itu petugas menekan &quot;Setujui dan terbitkan DP&quot;, lalu tagihan bulanan diterbitkan seperti pendaftaran dari aplikasi.</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
      <button className={btnPrimary} disabled={busy || !lengkap}>{busy ? "Menyimpan…" : "Simpan pendaftaran"}</button>
    </form>
  );
}
