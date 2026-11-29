import { z } from "zod";
import { ctx, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Result = z.object({ token: z.string().min(1), report: z.unknown() });

/** 浏览器回传验收结果。格式要合法、令牌要一致、只接受一次 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { token, report } = await readBody(req, Result);
    ctx(req).manager.submitTestResult((await params).id, token, report);
    return { ok: true };
  });
}
