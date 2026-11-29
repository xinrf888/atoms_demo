import { ctx } from "@/lib/server/context";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 一次运行的快照：状态、每个阶段、错误 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const run = ctx(req).repo.getRun((await params).id);
    if (!run) fail(404, "NOT_FOUND", "这次运行不存在。");
    return { run };
  });
}
