import { handler, idParam, jsonBody, type IdCtx } from "@/lib/api";
import { tandaiLunas } from "@/lib/services/konfirmasi";

// Tandai lunas: { kanal_id, tanggal_bayar (<= today, D2), nominal? (default = bill nominal) } -> konfirmasi_setoran, which also settles the pending proof.
export const POST = handler<IdCtx>("keuangan", async (req, user, ctx) => tandaiLunas(await idParam(ctx), await jsonBody(req), user.id));
