import { z } from "zod";
import { LIMITS } from "@/lib/config";
import { admitOrReject, ctx, newId, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const Create = z.object({
  idea: z.string().trim().min(1, "先写一句你想做什么。").max(LIMITS.maxPromptChars, "想法太长了，请精简到 2000 字以内。"),
  autoContinue: z.boolean().optional(),
});

/** 按编号批量取项目的概况（首页的"最近的项目"用） */
export function GET(req: Request) {
  return handle(() => {
    const { repo } = ctx(req);
    const ids = [...new Set((new URL(req.url).searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 50);
    return ids.flatMap((id) => {
      const p = repo.getProject(id);
      if (!p) return [];
      return [{ id: p.id, name: p.name, oneLiner: p.oneLiner, status: p.status, seeded: p.seeded, updatedAt: p.updatedAt, hasApp: !!repo.currentArtifacts(id).app_source }];
    });
  });
}

/** 新建项目并开始运行 */
export async function POST(req: Request) {
  return handle(async () => {
    const { manager, repo, key } = ctx(req);
    const { idea, autoContinue } = await readBody(req, Create);
    admitOrReject(repo, key);
    const project = repo.createProject({ id: newId() });
    const run = await manager.startRun(project.id, { type: "build", idea }, key, { autoContinue });
    return { project, run };
  }, { status: 201 });
}
