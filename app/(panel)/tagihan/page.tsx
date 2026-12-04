import Link from "next/link";
import { Badge } from "@/components/badge";
import { HalamanDaftar, type Kolom } from "@/components/halaman-daftar";
import { InputBukti, TandaiLunas } from "@/components/bukti-aksi";
import { TombolDetail } from "@/components/page";
import { PengingatButton } from "@/components/pengingat-button";
import { one, pageNum, perNum } from "@/components/table";
import { fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { daftarTagihan, kanalManual } from "@/lib/services/laporan";
import { today } from "@/lib/services/pendaftaran";

type Baris = Awaited<ReturnType<typeof daftarTagihan>>["rows"][number];

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = one(sp.q) ?? "";
  const status = one(sp.status) ?? "";
  const data = await daftarTagihan({ q, status, page: pageNum(sp.page), per: perNum(sp.per) });
  const user = await getCurrentUser();
  const bisa = !!user && can(user.peran, "keuangan");
  const hariIni = await today();
  const metode = bisa ? await kanalManual() : [];
  const kolom: Kolom<Baris>[] = [
    { judul: "No. tagihan", sel: (g) => g.nomor },
    { judul: "Peserta", sel: (g) => <Link className="font-semibold text-[var(--primary)]" href={`/pendaftaran/${g.pendaftaran_id}`}>{g.nama}</Link> },
    { judul: "Jenis", sel: (g) => (g.jenis === "dp" ? "DP" : "Bulanan") },
    { judul: "Periode", sel: (g) => g.periode },
    { judul: "Nominal", tipe: "uang", sel: (g) => g.nominal },
    { judul: "Terbit", sel: (g) => fmtTgl(g.terbit_pada) },
    { judul: "Jatuh tempo", sel: (g) => fmtTgl(g.jatuh_tempo) },
    { judul: "Status", sel: (g) => <Badge value={g.bukti_ditolak && g.status_tampil !== "menunggu_konfirmasi" ? "bukti_ditolak" : g.status_tampil} /> },
    {
      judul: "Aksi", tipe: "aksi",
      sel: (g) => (
        <>
          <TombolDetail href={`/pendaftaran/${g.pendaftaran_id}`} />
          {bisa && g.status_tampil !== "lunas" && g.status_pendaftaran === "aktif" && !g.menunggu_gateway && (
            <TandaiLunas tagihan={{ id: g.id, nomor: g.nomor, nominal: Number(g.nominal) }} metode={metode} hariIni={hariIni} />
          )}
          {bisa && g.status_tampil !== "lunas" && g.status_tampil !== "menunggu_konfirmasi" && g.status_pendaftaran === "aktif" && !g.menunggu_gateway && (
            <InputBukti tagihan={{ id: g.id, nomor: g.nomor, nominal: Number(g.nominal) }} hariIni={hariIni} />
          )}
          {bisa && g.status_tampil !== "lunas" && <PengingatButton id={g.id} nomor={g.nomor} lewat={g.status_tampil === "lewat_jatuh_tempo"} />}
          {g.menunggu_gateway && <Badge value="menunggu_gateway" />}
        </>
      ),
    },
  ];
  return (
    <HalamanDaftar ekspor="tagihan"
      judul="Tagihan" desc="Tagihan DP dan cicilan bulanan peserta. Bukti yang menunggu dicek di Konfirmasi setoran; kirim pengingat untuk tagihan yang belum dibayar."
      basis="/tagihan" cari="Cari no. tagihan, peserta" params={{ q, status }} data={data} kunci={(g) => g.id} kolom={kolom}
      chip={{ name: "status", opsi: [["", "Semua"], ["belum_dibayar", "Belum dibayar"], ["menunggu_konfirmasi", "Menunggu konfirmasi"], ["lunas", "Lunas"]] }}
    />
  );
}
