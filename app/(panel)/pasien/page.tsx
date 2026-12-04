import Link from "next/link";
import { Badge } from "@/components/badge";
import { HalamanDaftar } from "@/components/halaman-daftar";
import { TombolDetail } from "@/components/page";
import { one, pageNum, perNum } from "@/components/table";
import { PasienBaru } from "@/components/pasien-baru";
import { TautanTerhapus } from "@/components/tautan-terhapus";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { daftarPasien } from "@/lib/services/laporan";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = one(sp.q) ?? "";
  const user = await getCurrentUser();
  const data = await daftarPasien({ q, page: pageNum(sp.page), per: perNum(sp.per) });
  return (
    <HalamanDaftar ekspor="pasien"
      judul="Pasien" desc="Pasien ditambahkan dari panel atau dari aplikasi/API. Data pasien tidak diubah di panel. Pasien dikelompokkan menurut No. RM."
      aksi={<>{user && can(user.peran, "verifikasi") && <PasienBaru />}<TautanTerhapus entitas="pasien" /></>}
      basis="/pasien" cari="Cari nama, No. RM, No. HP" params={{ q }} data={data} kunci={(p) => p.no_rm}
      kolom={[
        { judul: "No. RM", sel: (p) => <Link className="font-semibold text-[var(--primary)]" href={`/pasien/${encodeURIComponent(p.no_rm)}`}>{p.no_rm}</Link> },
        { judul: "Nama", sel: (p) => p.nama },
        { judul: "No. HP", sel: (p) => p.no_hp },
        { judul: "Pendaftaran", tipe: "angka", sel: (p) => p.jumlah },
        { judul: "Status terakhir", sel: (p) => (p.status_terakhir ? <Badge value={p.status_terakhir} /> : <span className="text-[#888]">Belum mendaftar</span>) },
        { judul: "Total saldo", tipe: "uang", sel: (p) => p.total_saldo },
        { judul: "Aksi", tipe: "aksi", sel: (p) => <TombolDetail href={`/pasien/${encodeURIComponent(p.no_rm)}`} /> },
      ]}
    />
  );
}
