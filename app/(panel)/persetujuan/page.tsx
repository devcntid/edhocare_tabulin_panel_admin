import { Halaman, PageHeader, Section } from "@/components/page";
import { Table } from "@/components/table";
import { fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { persetujuanAktif, riwayatPersetujuan } from "@/lib/services/persetujuan";
import { PersetujuanPanel } from "./persetujuan-panel";

export default async function Page() {
  const [aktif, riwayat, user] = await Promise.all([persetujuanAktif(), riwayatPersetujuan(), getCurrentUser()]);
  const bisa = !!user && can(user.peran, "kelola_paket");
  return (
    <Halaman>
      <PageHeader
        title="Teks persetujuan"
        desc="Syarat yang dibaca dan disetujui pasien di langkah Persetujuan saat mendaftar dari aplikasi. Setiap simpan membuat versi baru; pasien yang sedang mengisi formulir dengan versi lama diminta membaca dan menyetujui ulang. Pendaftaran yang sudah masuk tetap mencatat versi yang dulu disetujui."
      />
      <PersetujuanPanel versi={aktif.versi} awal={aktif.paragraf} bisa={bisa} />
      <Section id="riwayat" title="Riwayat versi">
        <Table head={["Versi", "Waktu", "Admin", "Catatan", "Paragraf"]} empty={!riwayat.length}>
          {riwayat.map((r) => (
            <tr key={r.versi}>
              <td className="font-semibold">{r.versi}</td>
              <td className="whitespace-nowrap">{fmtTgl(r.dibuat_pada)}</td>
              <td>{r.admin_nama ?? "Sistem"}</td>
              <td>{r.catatan}</td>
              <td className="tabular-nums">{r.paragraf.length}</td>
            </tr>
          ))}
        </Table>
      </Section>
    </Halaman>
  );
}
