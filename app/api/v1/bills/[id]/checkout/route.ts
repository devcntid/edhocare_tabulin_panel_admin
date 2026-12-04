import { ApiError } from "@/lib/api";
import { appHandler } from "@/lib/app-api";
import { checkoutTagihan, gatewayAktif } from "@/lib/services/gateway";

// Gateway checkout (Midtrans Sandbox VA / Faspay). Disabled for the MVP (transfer + cash only): 410 unless TABULIN_GATEWAY_AKTIF=1.
export const POST = appHandler<{ params: Promise<{ id: string }> }>(async (req, pasien, ctx) => {
  if (!gatewayAktif()) throw new ApiError(410, "FITUR_TIDAK_AKTIF", "Pembayaran lewat gateway tidak tersedia. Bayar lewat transfer bank atau tunai di kasir.");
  return { status: 201, body: await checkoutTagihan(pasien, (await ctx.params).id, await req.json().catch(() => ({}))) };
});
