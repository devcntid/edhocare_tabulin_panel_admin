import { redirect } from "next/navigation";
import { Halaman, PageHeader } from "@/components/page";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { IMPOR_MAKS_BARIS, KOLOM_IMPOR } from "@/lib/services/impor";
import { persetujuanAktif } from "@/lib/services/persetujuan";
import { ImporForm } from "./impor-form";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user || !can(user.peran, "verifikasi")) redirect("/pendaftaran");
  return (
    <Halaman>
      <PageHeader title="Impor pendaftaran (CSV)" desc={`Beberapa pendaftaran manual sekaligus. Kolom: ${KOLOM_IMPOR.join(", ")}. Maksimal ${IMPOR_MAKS_BARIS} baris. Pasien yang belum ada di data pasien dibuat dari kolom nama dan no_hp (boleh kosong untuk pasien yang sudah ada). jenis_rencana: minimum atau disarankan. Pendaftaran tetap berstatus menunggu verifikasi sampai disetujui. Semua baris disimpan bersamaan atau tidak sama sekali.`} />
      <div className="max-w-3xl"><ImporForm persetujuan={await persetujuanAktif()} /></div>
    </Halaman>
  );
}
