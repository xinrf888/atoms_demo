import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { getConfig } from "@/lib/config";
import type { Repo } from "@/lib/db/repo";
import { checkQuota, consumeRun } from "@/lib/guardrails/limits";
import { getManager } from "@/lib/runs/manager";
import { fail, visitorKey } from "./http";

/** 每个接口一进来先拿到的东西：运行管理器、仓储、访客标识 */
export function ctx(req: Request) {
  const manager = getManager();
  return { manager, repo: manager.repo, key: visitorKey(req) };
}

export async function readBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail(400, "VALIDATION_ERROR", "请求的内容不是合法的数据。");
  }
  const r = schema.safeParse(raw);
  if (!r.success) return fail(400, "VALIDATION_ERROR", "提交的内容格式不对。");
  return r.data;
}

/** 要调用模型的操作先过额度这一关，通过后记一次 */
export function admitOrReject(repo: Repo, key: string): void {
  const q = checkQuota(repo, key, Date.now(), getConfig());
  if (!q.allowed) {
    fail(429, q.remainingBudget <= 0 ? "BUDGET_EXCEEDED" : "RATE_LIMITED", q.reason ?? "现在的生成次数已经用完。", { quota: q });
  }
  consumeRun(repo, key, Date.now());
}

export const newId = () => randomUUID();
