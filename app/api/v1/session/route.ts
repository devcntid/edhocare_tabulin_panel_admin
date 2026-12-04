import { NextResponse } from "next/server";
import { ApiError } from "@/lib/api";
import { errorApp } from "@/lib/app-api";
import { batasiLaju } from "@/lib/batas-laju";
import { withCors } from "@/lib/cors";
import { TOKEN_PASIEN_DETIK, buatTokenPasien } from "@/lib/pasien-token";
import { verifikasiTokenPortal } from "@/lib/portal-auth";
import { pastikanPasien } from "@/lib/services/pasien";

const perIp = new Map<string, { n: number; sampai: number }>();
const perUid = new Map<string, { n: number; sampai: number }>();
const JAM = 60 * 60_000;

/**
 * Exchange: the app's Portal Pasien access token (Bearer) for a Tabulin patient token. The Portal is asked once here (GET /me);
 * the No. RM comes from that answer, never from the request. Creates the patient on first use. Any body is ignored.
 */
export async function POST(req: Request) {
  try {
    const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) throw new ApiError(401, "TOKEN_PORTAL_TIDAK_VALID", "Sesi tidak valid. Silakan masuk kembali.");
    batasiLaju(perIp, req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "-", 20, JAM);
    const id = await verifikasiTokenPortal(token);
    batasiLaju(perUid, id.uid, 10, JAM);
    const { dibuat } = await pastikanPasien(id.no_rm, { nama: id.nama, no_hp: id.no_hp });
    if (dibuat) console.info(`[session] pasien baru dibuat uid=${id.uid} no_rm=${id.no_rm}`);
    return withCors(
      req,
      NextResponse.json(
        { access_token: await buatTokenPasien(id.no_rm, id.uid), token_type: "Bearer", expires_in: TOKEN_PASIEN_DETIK, dibuat },
        { status: dibuat ? 201 : 200 },
      ),
    );
  } catch (e) {
    return withCors(req, errorApp(e));
  }
}
