import { ctx } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 浏览器领取验收任务：拼装好的文档、要执行的检查、一次性令牌 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => ({ job: ctx(req).manager.claimTestJob((await params).id) }));
}
