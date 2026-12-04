import { handler, idParam, type IdCtx } from "@/lib/api";
import { bacaFormBukti } from "@/lib/services/berkas";
import { inputBuktiAdmin } from "@/lib/services/klaim";

// Input bukti by finance (multipart): sumber whatsapp (photo required) or kasir (no photo), tanggal_transfer, nama_pengirim?, catatan?, file_bukti?.
export const POST = handler<IdCtx>("keuangan", async (req, user, ctx) => {
  const id = await idParam(ctx);
  const form = await bacaFormBukti(req);
  return inputBuktiAdmin(id, form, user.id);
});
