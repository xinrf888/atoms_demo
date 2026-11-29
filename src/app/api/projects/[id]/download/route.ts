import { standaloneDocument } from "@/lib/artifacts/html";
import { ctx } from "@/lib/server/context";
import { toErrorResponse } from "@/lib/server/http";
import type { AppSource } from "@/lib/types";

export const dynamic = "force-dynamic";

/** 下载应用的独立 HTML：不带平台运行时，数据存在浏览器本地，可以离线打开。 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { repo } = ctx(req);
    const id = (await params).id;
    if (!repo.getProject(id)) return Response.json({ error: { code: "NOT_FOUND", message: "这个项目不存在。" } }, { status: 404 });
    const app = (repo.currentArtifacts(id).app_source ?? repo.listArtifacts(id, "app_source").at(-1))?.content as AppSource | undefined;
    if (!app) return Response.json({ error: { code: "NOT_FOUND", message: "这个项目还没有可下载的应用。" } }, { status: 404 });
    return new Response(standaloneDocument(app), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="app.html"` },
    });
  } catch (e) {
    return toErrorResponse(e);
  }
}
