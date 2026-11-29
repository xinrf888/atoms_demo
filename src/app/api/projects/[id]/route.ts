import { z } from "zod";
import { projectDetail } from "@/lib/runs/detail";
import { ctx, readBody } from "@/lib/server/context";
import { fail, handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Patch = z.object({ name: z.string().trim().min(1).max(40).optional(), oneLiner: z.string().trim().max(120).optional() });

type P = { params: Promise<{ id: string }> };

/** 工作台一打开就要的东西：项目、现行产出物、预览文档、运行、版本、决策 */
export function GET(req: Request, { params }: P) {
  return handle(async () => {
    const { repo } = ctx(req);
    return projectDetail(repo, (await params).id);
  });
}

export async function PATCH(req: Request, { params }: P) {
  return handle(async () => {
    const { repo } = ctx(req);
    const id = (await params).id;
    const patch = await readBody(req, Patch);
    if (!repo.getProject(id)) fail(404, "NOT_FOUND", "这个项目不存在。");
    repo.updateProject(id, patch);
    return { project: repo.getProject(id) };
  });
}
