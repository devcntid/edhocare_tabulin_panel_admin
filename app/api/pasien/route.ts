import { handler, jsonBody } from "@/lib/api";
import { buatPasien } from "@/lib/services/pasien";

// Adds a patient from the panel, so a registration can start without the temporary integration API. Same permission as a manual registration.
export const POST = handler("verifikasi", async (req, user) => buatPasien(await jsonBody(req), user.id));
