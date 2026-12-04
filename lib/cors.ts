// CORS for Expo web (Edho Care on localhost Metro) calling patient /api/v1 and mint.
// Native apps do not need this. Do not use `*` if credentials are ever sent; Bearer is enough.

const ALLOW = new Set([
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:8082",
  "http://127.0.0.1:8082",
]);

export function isAllowedOrigin(origin: string | null | undefined): origin is string {
  return Boolean(origin && ALLOW.has(origin));
}

/** Headers to attach when `Origin` is on the Expo web allowlist. Empty object otherwise. */
export function corsHeaders(req: Request | { headers: Headers }): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Idempotency-Key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** Copy CORS onto an existing response (patient / mint handlers). */
export function withCors(req: Request, res: Response): Response {
  const h = corsHeaders(req);
  if (!Object.keys(h).length) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(h)) out.headers.set(k, v);
  return out;
}
