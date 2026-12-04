import { Halaman, PageHeader, Section } from "@/components/page";
import { Table } from "@/components/table";
import { fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { rekeningTujuan } from "@/lib/services/konfirmasi";
import { RekeningPanel } from "./rekening-panel";

export default async function Page() {
  const [{ rekening, riwayat }, user] = await Promise.all([rekeningTujuan(), getCurrentUser()]);
  const bisa = !!user && can(user.peran, "keuangan");
  const r = (x: { nama_bank: string | null; nomor_rekening: string | null; nama_rekening: string | null } | null) =>
    x ? `${x.nama_bank ?? "-"} ${x.nomor_rekening ?? "-"} a.n. ${x.nama_rekening ?? "-"}` : "-";
  return (
    <Halaman>
      <PageHeader title="Rekening tujuan transfer" desc="Rekening yang tampil di layar Bayar aplikasi pasien. Pasien mentransfer ke rekening ini lalu mengunggah bukti. Selama nomor rekening kosong, metode transfer tidak ditampilkan di aplikasi." />
      <RekeningPanel awal={{ nama_bank: rekening.nama_bank ?? "", nomor_rekening: rekening.nomor_rekening ?? "", nama_rekening: rekening.nama_rekening ?? "" }} bisa={bisa} />
      <Section id="riwayat" title="Riwayat perubahan rekening">
        <Table head={["Waktu", "Admin", "Sebelum", "Sesudah", "Catatan"]} empty={!riwayat.length}>
          {riwayat.map((l) => (
            <tr key={l.id}><td className="whitespace-nowrap">{fmtTgl(l.dibuat_pada)}</td><td>{l.admin_nama ?? "-"}</td><td>{r(l.sebelum)}</td><td>{r(l.sesudah)}</td><td>{l.sesudah?.catatan ?? ""}</td></tr>
          ))}
        </Table>
      </Section>
    </Halaman>
  );
}
