import { ctx, admitOrReject } from "@/lib/server/context";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 重试：从失败的那一步接着做，之前完成的不重做 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { manager, repo, key } = ctx(req);
    const id = (await params).id;
    const prev = repo.getRun(id);
    if (!prev) fail(404, "NOT_FOUND", "这次运行不存在。");
    if (prev.status !== "failed" && prev.status !== "interrupted") fail(409, "CONFLICT", "这次运行没有失败，不需要重试。");
    admitOrReject(repo, key);
    const run = await manager.startRun(prev.projectId, { type: "retry", fromRunId: id }, key, { autoContinue: false });
    return { run };
  }, { status: 202 });
}
