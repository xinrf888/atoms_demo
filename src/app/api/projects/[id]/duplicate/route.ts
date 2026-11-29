import { projectDetail } from "@/lib/runs/detail";
import { ctx, newId } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 复制一份。示例项目是只读的，想改就先复制 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { repo } = ctx(req);
    const copy = repo.copyProject((await params).id, newId());
    return projectDetail(repo, copy.id);
  }, { status: 201 });
}
