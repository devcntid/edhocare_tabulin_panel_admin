import { ApiError, errorResponse, idParam, type IdCtx } from "@/lib/api";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { ambilBerkas, metaBerkas } from "@/lib/services/berkas";

/**
 * Admin view of a payment proof. `no-cache` + ETag: the browser revalidates every time (nothing usable stays after logout on a shared
 * PC) and the 304 path reads only the size, never the bytes. `sandbox` CSP + nosniff keep a crafted file from running anything.
 */
export async function GET(req: Request, ctx: IdCtx) {
  try {
    const user = await getCurrentUser();
    if (!user) throw new ApiError(401, "BELUM_LOGIN", "Silakan login terlebih dahulu.");
    if (!can(user.peran, "lihat")) throw new ApiError(403, "DILARANG", "Anda tidak memiliki akses untuk aksi ini.");
    const id = await idParam(ctx);
    const etag = `"klaim-${id}-${(await metaBerkas(id)).ukuran}"`;
    const cache = { ETag: etag, "Cache-Control": "private, no-cache", Vary: "Cookie" };
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: cache });
    const b = await ambilBerkas(id);
    return new Response(new Uint8Array(b.isi), {
      headers: { "Content-Type": b.tipe, "Content-Disposition": `inline; filename="${b.nama}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", ...cache },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
