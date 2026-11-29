import type { AppSource, TestPlan } from "@/lib/types";

/**
 * 代码阶段"补钩子"用的纯函数：算出缺哪些 data-test 钩子、把模型给的补丁应用到原文上。
 * 只有纯函数，不碰模型；模型调用在 engine/hooks.ts 里（ADR-0006：引擎层内部步骤，用户看不到）。
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 验收计划要求的全部钩子名，去重，保持首次出现的顺序。和 staticCheck 用的是同一份清单 */
export function requiredHooks(plan: TestPlan): string[] {
  return [...new Set(plan.checks.flatMap((c) => c.hooks ?? []))];
}

/**
 * 还缺的钩子名，按 requiredHooks 的顺序。
 * 判断方式和 staticCheck 一致：正文里出现 data-test="钩子名"（单引号或双引号，等号两侧可以有空白）就算有。
 * staticCheck 自己的那条正则没有抽出来（不改它的文件），patches.test.ts 里有测试保证两者口径一致。
 */
export function missingHooks(app: AppSource, plan: TestPlan): string[] {
  return requiredHooks(plan).filter((h) => !new RegExp(`data-test\\s*=\\s*["']${escapeRegExp(h)}["']`).test(app.bodyHtml));
}

export interface Patch {
  /** 原文里逐字出现的一段 */
  find: string;
  /** 加了 data-test 属性之后的那一段 */
  replace: string;
}

/** replace 必须是 find 原样加上一些字符：find 的每个字符都还在、顺序不变，只允许插入 */
export function isInsertionOnly(find: string, replace: string): boolean {
  let i = 0;
  for (const ch of replace) {
    if (i < find.length && find[i] === ch) i += 1;
  }
  return i === find.length;
}

/**
 * 按顺序把补丁应用到原文上：每个 find 在"当前文本"里找第一处替换（所以后一个补丁能看到前一个的结果）。
 * 任何一个 find 找不到、find 为空、或者 replace 不是只插入，就整体放弃，返回 null，原文不动。
 */
export function applyPatches(text: string, patches: Patch[]): string | null {
  let out = text;
  for (const p of patches) {
    if (!p.find || !isInsertionOnly(p.find, p.replace)) return null;
    const i = out.indexOf(p.find);
    if (i < 0) return null;
    out = out.slice(0, i) + p.replace + out.slice(i + p.find.length);
  }
  return out;
}
