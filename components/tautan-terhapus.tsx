import Link from "next/link";
import { btnSecondary } from "@/components/ui";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { jumlahTerhapus } from "@/lib/services/soft-delete";

/** Shortcut to "Data terhapus" on a list page; super admin only, hidden when nothing is hidden. */
export async function TautanTerhapus({ entitas }: { entitas: "pendaftaran" | "pasien" }) {
  const user = await getCurrentUser();
  if (!user || !can(user.peran, "hapus_data")) return null;
  const n = await jumlahTerhapus(entitas);
  if (!n) return null;
  return <Link href={`/terhapus#${entitas}`} className={btnSecondary}>Data terhapus ({n})</Link>;
}
