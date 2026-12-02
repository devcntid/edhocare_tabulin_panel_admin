import { handler } from "@/lib/api";
import { pulihkan } from "@/lib/services/soft-delete";

type Ctx = { params: Promise<{ entitas: string; id: string }> };

export const POST = handler<Ctx>("lihat", async (_req, user, ctx) => {
  const { entitas, id } = await ctx.params;
  await pulihkan(entitas, decodeURIComponent(id), user.peran, user.id);
  return { ok: true };
});
