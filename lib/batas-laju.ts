// In-process rate limit (per server instance, resets on restart). Enough to slow abuse on the free tier; not a global limit.
import { ApiError } from "@/lib/api";

export function batasiLaju(peta: Map<string, { n: number; sampai: number }>, kunci: string, maks: number, jendelaMs: number) {
  const now = Date.now();
  const t = peta.get(kunci);
  const aktif = t && t.sampai > now;
  const n = aktif ? t.n + 1 : 1;
  peta.set(kunci, { n, sampai: aktif ? t.sampai : now + jendelaMs });
  if (peta.size > 10_000) for (const [k, v] of peta) if (v.sampai <= now) peta.delete(k);
  if (n > maks) throw new ApiError(429, "TERLALU_BANYAK", "Terlalu banyak permintaan. Coba lagi nanti.");
}
