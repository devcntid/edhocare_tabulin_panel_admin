// Verifies the patient's Portal Pasien login by asking the Portal itself: GET {PORTAL_PASIEN_BASE_URL}/me with the same Bearer.
// Used only when the app exchanges its Portal token for a Tabulin token (POST /api/v1/session), never on other /api/v1 calls.
// The token and the /me body are never logged.
import { ApiError } from "@/lib/api";
import { hpValid } from "@/lib/telepon";

export type IdentitasPortal = { uid: string; no_rm: string; nama: string; no_hp: string | null };

type Me = {
  person?: { uid?: unknown; givenName?: unknown; familyName?: unknown };
  linkedHospitals?: { hospitalCode?: unknown; medicalRecordNumber?: unknown }[];
  contacts?: { telecomSystem?: unknown; telecomValue?: unknown; isLogin?: unknown; verifiedAt?: unknown }[];
};

const TIMEOUT_MS = 5000;

/** One leading 0, no country code: 62812..., +62 812..., 0812... all become 0812... (same rule as the app and E-04). */
/** The Portal masks the number ("62821****0818"). A masked or malformed value is no phone: null, never a guess. */
function hpTerbaca(raw: string): string | null {
  if (raw.includes("*")) return null;
  return hpValid(raw);
}

const teks = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const tidakTersedia = () => new ApiError(503, "PORTAL_TIDAK_TERSEDIA", "Layanan login belum dapat dihubungi. Silakan coba lagi.");

async function ambilMe(token: string): Promise<Response> {
  const base = (process.env.PORTAL_PASIEN_BASE_URL ?? "").replace(/\/+$/, "");
  if (!base) throw new ApiError(503, "TIDAK_DIKONFIGURASI", "Layanan login belum dikonfigurasi.");
  // One retry for a network failure or a 5xx; a 4xx answer is final.
  for (let percobaan = 0; ; percobaan++) {
    try {
      const res = await fetch(`${base}/me`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status < 500 || percobaan === 1) return res;
    } catch {
      if (percobaan === 1) throw tidakTersedia();
    }
  }
}

/** Returns who the Portal says this token belongs to. Throws ApiError (401/403/409/503) otherwise. */
export async function verifikasiTokenPortal(token: string): Promise<IdentitasPortal> {
  const res = await ambilMe(token);
  if (res.status === 401 || res.status === 403) throw new ApiError(401, "TOKEN_PORTAL_TIDAK_VALID", "Sesi tidak valid. Silakan masuk kembali.");
  if (!res.ok) throw tidakTersedia();
  const me = (await res.json().catch(() => null)) as Me | null;
  const uid = teks(me?.person?.uid);
  if (!me || !uid) throw tidakTersedia();

  // One person has one No. RM across Edelweiss: every non-empty RM must be the same value, whatever hospital it came from.
  const rm = new Map<string, string[]>();
  for (const h of me.linkedHospitals ?? []) {
    const nomor = teks(h.medicalRecordNumber);
    if (nomor) rm.set(nomor, [...(rm.get(nomor) ?? []), teks(h.hospitalCode)]);
  }
  if (rm.size === 0) throw new ApiError(403, "RM_TIDAK_TERHUBUNG", "No. RM akun ini belum tersedia.");
  if (rm.size > 1) {
    console.warn(`[portal-auth] RM_GANDA uid=${uid} rs=${[...rm.values()].flat().join(",")}`);
    throw new ApiError(409, "RM_GANDA", "Data No. RM akun ini perlu diperiksa. Hubungi rumah sakit.");
  }

  const nama = [teks(me.person?.givenName), teks(me.person?.familyName)].filter(Boolean).join(" ");
  const kontak = (me.contacts ?? []).find((c) => c.isLogin === true && teks(c.telecomSystem) === "phone" && teks(c.telecomValue));
  return { uid, no_rm: [...rm.keys()][0], nama, no_hp: kontak ? hpTerbaca(teks(kontak.telecomValue)) : null };
}
