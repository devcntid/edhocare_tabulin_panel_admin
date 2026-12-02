"use client";
import { useRouter } from "next/navigation";
import { ConfirmButton } from "@/components/confirm-button";
import { useApi } from "@/components/use-api";

const cls = "rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50";

/** Super admin only (the page decides whether to render it; the API checks again). Hides the data, asks for a reason, can be restored on /terhapus. */
export function HapusSoftButton({ entitas, refId, nama, rincian, setelah }: { entitas: "pendaftaran" | "pasien"; refId: string | number; nama: string; rincian: string; setelah: string }) {
  const api = useApi();
  const router = useRouter();
  return (
    <ConfirmButton className={cls} label="Hapus" danger confirmLabel="Hapus" galat={api.error}
      title={`Hapus ${nama}?`} message={`${rincian} Data disembunyikan dari panel dan aplikasi pasien, bukan dihapus permanen, dan bisa dipulihkan dari menu Data terhapus.`}
      inputLabel="Alasan penghapusan (wajib)"
      onConfirm={async (alasan) => {
        const ok = await api.call(`/api/hapus/soft/${entitas}/${encodeURIComponent(String(refId))}`, { alasan }, "DELETE");
        if (ok) router.push(setelah);
        return ok;
      }} />
  );
}

export function PulihkanButton({ entitas, refId, nama }: { entitas: "pendaftaran" | "pasien"; refId: string | number; nama: string }) {
  const api = useApi();
  return (
    <ConfirmButton className="rounded-lg border border-[var(--primary)] bg-white px-3 py-1.5 text-xs font-semibold text-[var(--primary)] hover:bg-[#f2f8fb]" label="Pulihkan" galat={api.error}
      title={`Pulihkan ${nama}?`} message="Data tampil kembali di panel dan aplikasi pasien." confirmLabel="Pulihkan"
      onConfirm={() => api.call(`/api/hapus/soft/${entitas}/${encodeURIComponent(String(refId))}/pulihkan`)} />
  );
}
