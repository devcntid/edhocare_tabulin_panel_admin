import { redirect } from "next/navigation";
import { Badge } from "@/components/badge";
import { PulihkanButton } from "@/components/hapus-soft-button";
import { Halaman, PageHeader, Section } from "@/components/page";
import { Table, Uang } from "@/components/table";
import { fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { daftarTerhapus } from "@/lib/services/soft-delete";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user || !can(user.peran, "hapus_data")) redirect("/");
  const d = await daftarTerhapus();
  return (
    <Halaman>
      <PageHeader title="Data terhapus" desc="Pendaftaran dan pasien yang disembunyikan. Pulihkan untuk menampilkannya lagi di panel dan aplikasi pasien." />
      <Section id="pendaftaran" title="Pendaftaran">
        <Table head={["No.", "Nama", "No. RM", "Status", "Saldo", "Dihapus", "Alasan", "Aksi"]} empty={!d.pendaftaran.length}>
          {d.pendaftaran.map((p) => (
            <tr key={p.id}>
              <td className="font-semibold">{p.nomor}</td><td>{p.nama}</td><td>{p.no_rm}</td><td><Badge value={p.status_pendaftaran} /></td>
              <Uang v={Number(p.saldo)} />
              <td className="whitespace-nowrap">{fmtTgl(p.dihapus_pada)}<div className="text-xs text-[#5b6b78]">{p.dihapus_oleh_nama ?? "-"}</div></td>
              <td className="max-w-xs">{p.alasan_hapus}</td>
              <td className="w-px whitespace-nowrap"><PulihkanButton entitas="pendaftaran" refId={p.id} nama={p.nomor} /></td>
            </tr>
          ))}
        </Table>
      </Section>
      <Section id="pasien" title="Pasien">
        <Table head={["No. RM", "Nama", "No. HP", "Dihapus", "Alasan", "Aksi"]} empty={!d.pasien.length}>
          {d.pasien.map((p) => (
            <tr key={p.no_rm}>
              <td className="font-semibold">{p.no_rm}</td><td>{p.nama}</td><td>{p.no_hp}</td>
              <td className="whitespace-nowrap">{fmtTgl(p.dihapus_pada)}<div className="text-xs text-[#5b6b78]">{p.dihapus_oleh_nama ?? "-"}</div></td>
              <td className="max-w-xs">{p.alasan_hapus}</td>
              <td className="w-px whitespace-nowrap"><PulihkanButton entitas="pasien" refId={p.no_rm} nama={p.no_rm} /></td>
            </tr>
          ))}
        </Table>
      </Section>
    </Halaman>
  );
}
