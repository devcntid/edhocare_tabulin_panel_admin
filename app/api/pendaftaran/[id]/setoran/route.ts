import { handler, idParam, jsonBody, type IdCtx } from "@/lib/api";
import { bacaFormBukti, periksaBerkas } from "@/lib/services/berkas";
import { konfirmasiSetoranManual } from "@/lib/services/pendaftaran";

// Manual confirmation of a bank-transfer or cash deposit (tanggal_bayar, nominal, kanal_id, optional tagihan_id). Same ledger function as the API path.
// JSON, or multipart/form-data with the same fields plus an optional `bukti` file (JPG, PNG, same rules as claim proofs) kept with the deposit.
export const POST = handler<IdCtx>("keuangan", async (req, user, ctx) => {
  const id = await idParam(ctx);
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) return konfirmasiSetoranManual(id, await jsonBody(req), user.id);
  const form = await bacaFormBukti(req);
  const f = (k: string) => { const v = form.get(k); return typeof v === "string" && v !== "" ? v : undefined; };
  const berkas = form.get("bukti");
  return konfirmasiSetoranManual(
    id,
    { tanggal_bayar: f("tanggal_bayar"), nominal: f("nominal"), tagihan_id: f("tagihan_id") ? Number(f("tagihan_id")) : null, kanal_id: f("kanal_id") ? Number(f("kanal_id")) : undefined },
    user.id,
    berkas instanceof File && berkas.size > 0 ? await periksaBerkas(berkas) : undefined,
  );
});
