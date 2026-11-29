import { OpsSchema, syncAppData } from "@/lib/server/appdata";
import { ctx, readBody } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** 沙箱里的应用每次写数据，同步到这里 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { repo } = ctx(req);
    const { ops } = await readBody(req, OpsSchema);
    syncAppData(repo, (await params).id, ops);
    return { ok: true };
  });
}
