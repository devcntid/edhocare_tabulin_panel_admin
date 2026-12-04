import { NextResponse, type NextRequest } from "next/server";
import { corsHeaders, isAllowedOrigin } from "@/lib/cors";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

// Cheap gate: redirect page requests without a valid session cookie to /login.
// API handlers and pages re-check the user against the database.
// Patient API paths (/api/v1/*): CORS for Expo web (localhost Metro) preflight + ACAO.
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const isPatientApi = path.startsWith("/api/v1/");

  if (isPatientApi) {
    const origin = req.headers.get("origin");
    const headers = corsHeaders(req);

    if (req.method === "OPTIONS") {
      return new NextResponse(null, {
        status: 204,
        headers: isAllowedOrigin(origin) ? headers : { Allow: "GET, POST, PATCH, PUT, DELETE, OPTIONS" },
      });
    }

    if (!Object.keys(headers).length) return NextResponse.next();
    const res = NextResponse.next();
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  }

  const uid = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!uid) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/v1/:path*",
    "/((?!api|login|_next/static|_next/image|favicon.ico|icon.png|logo.png|logo-mark.png).*)",
  ],
};
