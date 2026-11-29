import { getConfig } from "@/lib/config";
import { checkQuota } from "@/lib/guardrails/limits";
import { ctx } from "@/lib/server/context";
import { handle } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return handle(() => {
    const { repo, key } = ctx(req);
    return { quota: checkQuota(repo, key, Date.now(), getConfig()), model: Boolean(getConfig().modelApiKey) };
  });
}
