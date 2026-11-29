import { ctx, admitOrReject } from "@/lib/server/context";
import { editArtifact } from "@/lib/runs/edits";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 专业档修改产出物：需求、验收计划（JSON）或代码（{ html }） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; kind: string }> }) {
  return handle(async () => {
    const { manager, repo, key } = ctx(req);
    const { id, kind } = await params;
    if (kind !== "spec" && kind !== "test_plan" && kind !== "app_source") fail(400, "VALIDATION_ERROR", "这一项不能直接修改。");
    const body: unknown = await req.json().catch(() => null);
    if (kind !== "app_source") admitOrReject(repo, key); // 改需求和验收计划要重跑模型
    const run = await editArtifact({ repo, manager }, id, kind, body, key);
    return { run };
  }, { status: 202 });
}
