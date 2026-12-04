import { appHandler } from "@/lib/app-api";
import { batalkanKlaim } from "@/lib/services/klaim";

// E-16: the patient withdraws a proof that is still waiting for the cashier. `id` is the claim number (id_klaim).
export const POST = appHandler<{ params: Promise<{ id: string }> }>(async (_req, pasien, ctx) => ({ body: await batalkanKlaim(pasien, (await ctx.params).id) }));
