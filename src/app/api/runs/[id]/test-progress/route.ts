import { z } from "zod";
import { ctx, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Progress = z.object({ checkId: z.string().max(40), status: z.string().max(20) });

/** 验收执行时每条检查的进度，转给正在看的人 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { checkId, status } = await readBody(req, Progress);
    ctx(req).manager.progress((await params).id, checkId, status);
    return { ok: true };
  });
}
