import { ApiError, handler, type IdCtx } from "@/lib/api";

// Retired (D1): Setujui activates the registration and issues the DP bill; there is no VA step. The DB function pasang_va stays for legacy data.
export const POST = handler<IdCtx>("keuangan", async () => {
  throw new ApiError(410, "FITUR_TIDAK_AKTIF", "Pasang VA sudah tidak dipakai. Setujui pendaftaran untuk menerbitkan tagihan DP.");
});
