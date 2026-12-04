import { handler, jsonBody } from "@/lib/api";
import { rekeningTujuan, ubahRekening } from "@/lib/services/konfirmasi";

// Rekening tujuan transfer (plan §4): the account rows of kanal transfer_bank_manual. Every change needs a catatan and lands in audit_log.
export const GET = handler("lihat", async () => rekeningTujuan());
export const PATCH = handler("keuangan", async (req, user) => ubahRekening(await jsonBody(req), user.id));
