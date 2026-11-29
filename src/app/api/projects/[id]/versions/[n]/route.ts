import { projectDetail } from "@/lib/runs/detail";
import { restoreVersion } from "@/lib/runs/edits";
import { ctx } from "@/lib/server/context";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 恢复到某个版本。不调用模型。 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  return handle(async () => {
    const { repo } = ctx(req);
    const { id, n } = await params;
    const number = Number(n);
    if (!Number.isInteger(number) || number < 1) fail(404, "NOT_FOUND", "没有这个版本。");
    restoreVersion(repo, id, number);
    return projectDetail(repo, id);
  });
}
