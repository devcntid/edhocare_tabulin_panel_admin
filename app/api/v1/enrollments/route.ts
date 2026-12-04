import { ApiError } from "@/lib/api";
import { appHandler, bodyJson } from "@/lib/app-api";
import { daftarApp } from "@/lib/services/app";

export const POST = appHandler(async (req, pasien) => {
  // kunci_idempotensi allows 8-100 characters; a bad header is the client's error (422), not a 500 from the CHECK constraint.
  const kunci = req.headers.get("idempotency-key")?.trim() || null;
  if (kunci && (kunci.length < 8 || kunci.length > 100)) {
    throw new ApiError(422, "VALIDATION_ERROR", "Data tidak valid.", { "Idempotency-Key": "Idempotency-Key harus 8 sampai 100 karakter." });
  }
  return { status: 201, body: await daftarApp(pasien, await bodyJson(req), kunci) };
});
