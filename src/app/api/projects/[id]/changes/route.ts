import { z } from "zod";
import { LIMITS } from "@/lib/config";
import { admitOrReject, ctx, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Change = z.object({ request: z.string().trim().min(1, "先说说想改什么。").max(LIMITS.maxPromptChars) });

/** 追加修改：不经过关卡，回归全部验收 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { manager, repo, key } = ctx(req);
    const { request } = await readBody(req, Change);
    admitOrReject(repo, key);
    const run = await manager.startRun((await params).id, { type: "change", request }, key, { autoContinue: false });
    return { run };
  }, { status: 202 });
}
