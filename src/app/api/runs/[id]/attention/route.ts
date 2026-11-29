import { z } from "zod";
import { ctx, admitOrReject, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Choice = z.object({ choice: z.enum(["fix_again", "accept"]) });

/** 两轮打回仍不过时交给用户决定：再修一轮 / 接受当前版本 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { manager, repo, key } = ctx(req);
    const { choice } = await readBody(req, Choice);
    if (choice === "fix_again") admitOrReject(repo, key);
    manager.resolveAttention((await params).id, choice);
    return { ok: true };
  });
}
