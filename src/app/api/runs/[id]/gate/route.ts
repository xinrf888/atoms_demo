import { z } from "zod";
import { ctx, readBody } from "@/lib/server/context";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Gate = z.object({
  action: z.enum(["confirm", "revise"]),
  feedback: z.string().trim().max(500).optional(),
});

/** 需求确认卡：就这样做 / 改一下 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { manager } = ctx(req);
    const d = await readBody(req, Gate);
    if (d.action === "revise" && !d.feedback) fail(400, "VALIDATION_ERROR", "想改哪里？请写一句。");
    manager.resolveGate((await params).id, d.action === "revise" ? { action: "revise", feedback: d.feedback ?? "" } : { action: "confirm" });
    return { ok: true };
  });
}
