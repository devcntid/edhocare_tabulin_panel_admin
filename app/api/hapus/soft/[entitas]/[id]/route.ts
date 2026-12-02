import { handler } from "@/lib/api";
import { hapusSoft } from "@/lib/services/soft-delete";

type Ctx = { params: Promise<{ entitas: string; id: string }> };

// Soft delete of a registration or patient. Body: { alasan }. Permission (super admin) is checked inside hapusSoft.
export const DELETE = handler<Ctx>("lihat", async (req, user, ctx) => {
  const { entitas, id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { alasan?: unknown };
  await hapusSoft(entitas, decodeURIComponent(id), user.peran, user.id, typeof body.alasan === "string" ? body.alasan : "");
  return { ok: true };
});
