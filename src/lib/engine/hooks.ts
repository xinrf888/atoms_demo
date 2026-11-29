import { z } from "zod";
import { parseAppHtml, sourceDocument } from "@/lib/artifacts/html";
import { applyPatches, missingHooks } from "@/lib/artifacts/patches";
import { ArtifactValidationError, completeJson, ModelTimeoutError, ModelUnavailableError } from "@/lib/model";
import type { ModelClient } from "@/lib/model";
import type { AppSource, TestPlan, Usage } from "@/lib/types";
import { HOOK_FILL_SYSTEM, buildHookPatchPrompt, buildHookRewritePrompt } from "./prompts";

/**
 * 代码阶段的内部步骤（ADR-0006：引擎层自己的事，平台和用户都看不到）：
 * 工程师写完的页面缺验收要求的 data-test 钩子时，先让它打补丁，补不上再整份重写，两次都不行就原样返回。
 * 任何失败都不抛出：后面的静态检查和打回会接住。
 */

export type HookFillOutcome = "complete" | "patched" | "rewritten" | "failed";

export interface HookFillResult {
  /** 补齐后的交付物；没补齐时就是传进来的那个对象 */
  app: AppSource;
  /** 补钩子几次调用的 token 用量之和；没调用就是全 0 */
  usage: Usage;
  outcome: HookFillOutcome;
  /** 没一次补齐时的原因，给排查用 */
  note?: string;
}

export interface HookFillOptions {
  /** 每次补钩子调用的超时上限（毫秒）；阶段的总超时仍由 signal 负责 */
  timeoutMs?: Partial<Record<"patch" | "rewrite", number>>;
}

/** 每次补钩子调用的超时上限：补丁输出很短；重写要输出整份 HTML，但也不该让用户干等 */
export const HOOK_FILL_TIMEOUT_MS = { patch: 45_000, rewrite: 90_000 } as const;
/** 每次补钩子调用的输出上限：重写和写代码一样 */
export const HOOK_FILL_MAX_TOKENS = { patch: 2_000, rewrite: 16_000 } as const;

const PatchSchema = z.array(z.object({ find: z.string().min(1), replace: z.string().min(1) }));
const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, latencyMs: 0 };

/** 几次模型调用的 token 用量逐项相加 */
export function addUsage(...items: Usage[]): Usage {
  return items.reduce((a, b) => ({ inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, latencyMs: a.latencyMs + b.latencyMs }), ZERO_USAGE);
}

/** 这次调用自己的超时，和阶段信号合在一起：任何一个先中止，这次调用就算结束 */
function within(signal: AbortSignal, capMs: number): AbortSignal {
  return capMs > 0 ? AbortSignal.any([signal, AbortSignal.timeout(capMs)]) : signal;
}

/** 失败原因的分类，口径同 teamPipeline 的 translate：中止或超时、服务不可用、格式不对、其他 */
function why(e: unknown, signal: AbortSignal): string {
  if (signal.aborted || e instanceof ModelTimeoutError) return "timeout";
  if (e instanceof ModelUnavailableError) return "unavailable";
  if (e instanceof ArtifactValidationError) return "invalid_json";
  return "error";
}

/** 验收计划里用到这些钩子的检查（标题、操作、断言），序列化成一行给模型看 */
function checksFor(plan: TestPlan, missing: string[]): string {
  const checks = plan.checks.filter((c) => (c.hooks ?? []).some((h) => missing.includes(h)));
  return JSON.stringify(checks.map((c) => ({ title: c.title, steps: c.steps, expect: c.expect })));
}

export async function fillMissingHooks(model: ModelClient, app: AppSource, plan: TestPlan | undefined, signal: AbortSignal, opts: HookFillOptions = {}): Promise<HookFillResult> {
  const missing0 = plan ? missingHooks(app, plan) : [];
  if (!plan || !missing0.length) return { app, usage: ZERO_USAGE, outcome: "complete" };

  let doc = sourceDocument(app);
  let missing = missing0;
  let usage = ZERO_USAGE;
  const notes: string[] = [];

  // 1. 补丁：只输出 find / replace，平台按顺序应用后重新解析、重新算缺什么
  if (!signal.aborted) {
    const sig = within(signal, opts.timeoutMs?.patch ?? HOOK_FILL_TIMEOUT_MS.patch);
    try {
      const out = await completeJson(model, {
        system: HOOK_FILL_SYSTEM,
        prompt: buildHookPatchPrompt(doc, missing, checksFor(plan, missing)),
        schema: PatchSchema,
        maxTokens: HOOK_FILL_MAX_TOKENS.patch,
        signal: sig,
      });
      usage = addUsage(usage, out.usage);
      const patched = applyPatches(doc, out.value);
      const reparsed = patched !== null ? parseAppHtml(patched) : null;
      const still = reparsed ? missingHooks(reparsed, plan) : null;
      if (reparsed && still?.length === 0) return { app: reparsed, usage, outcome: "patched" };
      notes.push(patched === null ? "patch_mismatch" : reparsed ? `patch_incomplete:${(still ?? []).join(",")}` : "patch_unparseable");
      // 补丁对得上但没补齐：在补过的文档上继续重写，要加的属性更少
      if (patched !== null && reparsed && still) {
        doc = patched;
        missing = still;
      }
    } catch (e) {
      notes.push(`patch_${why(e, sig)}`);
    }
  }

  // 阶段已经超时或运行被中断：不再花时间重写
  if (signal.aborted) return { app, usage, outcome: "failed", note: [...notes, "aborted"].join(" ") };

  // 2. 整份重写：输出加了属性的完整 HTML，重新解析、重新算缺什么
  const sig = within(signal, opts.timeoutMs?.rewrite ?? HOOK_FILL_TIMEOUT_MS.rewrite);
  try {
    const out = await model.complete({
      system: HOOK_FILL_SYSTEM,
      prompt: buildHookRewritePrompt(doc, missing, checksFor(plan, missing)),
      maxTokens: HOOK_FILL_MAX_TOKENS.rewrite,
      signal: sig,
    });
    usage = addUsage(usage, out.usage);
    const rewritten = parseAppHtml(out.text);
    const still = rewritten ? missingHooks(rewritten, plan) : null;
    if (rewritten && still?.length === 0) return { app: rewritten, usage, outcome: "rewritten" };
    notes.push(rewritten ? `rewrite_incomplete:${(still ?? []).join(",")}` : "rewrite_unparseable");
  } catch (e) {
    notes.push(`rewrite_${why(e, sig)}`);
  }

  return { app, usage, outcome: "failed", note: notes.join(" ") };
}
