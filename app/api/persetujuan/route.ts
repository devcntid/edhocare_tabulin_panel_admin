import { handler, jsonBody } from "@/lib/api";
import { persetujuanAktif, riwayatPersetujuan, ubahPersetujuan } from "@/lib/services/persetujuan";

// Consent text for the app's Persetujuan step. PATCH saves a new version (v1 -> v2 ...); patients re-agree on the next enrollment.
export const GET = handler("lihat", async () => ({ aktif: await persetujuanAktif(), riwayat: await riwayatPersetujuan() }));
export const PATCH = handler("kelola_paket", async (req, user) => ubahPersetujuan(await jsonBody(req), user.id));
