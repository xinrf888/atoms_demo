import vm from "node:vm";
import { parseFragment } from "parse5";
import { LIMITS } from "@/lib/config";
import type { AppSource, TestPlan } from "@/lib/types";

/**
 * 代码进浏览器之前的静态检查。任何一项不过就进入打回，省掉一次浏览器往返（见 docs/architecture.md 5.6）。
 */

/** parse5 默认树里我们用到的字段 */
interface PNode {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string }[];
  value?: string;
  childNodes: PNode[];
}

function walk(parent: PNode, fn: (el: PNode & { tagName: string; attrs: { name: string; value: string }[] }) => void): void {
  for (const node of parent.childNodes ?? []) {
    if (typeof node.tagName === "string") {
      fn(node as PNode & { tagName: string; attrs: { name: string; value: string }[] });
      walk(node, fn);
    }
  }
}

function attr(el: { attrs?: { name: string; value: string }[] }, name: string): string | undefined {
  return el.attrs?.find((a) => a.name === name)?.value;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function staticCheck(app: AppSource, plan: TestPlan): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const forbidden = new Set<string>();
  const fragment = parseFragment(app.bodyHtml, { scriptingEnabled: false }) as unknown as PNode;

  walk(fragment, (el) => {
    const a: Record<string, string> = {};
    for (const x of el.attrs ?? []) a[x.name] = x.value;
    if ((el.tagName === "script" && a.src) || (el.tagName === "link" && a.href)) forbidden.add(el.tagName);
    if (["base", "iframe", "object", "embed"].includes(el.tagName)) forbidden.add(el.tagName);
  });
  if (forbidden.size) {
    problems.push(`引用了外部资源或不允许的元素（${[...forbidden].join("、")}），只能用内联的脚本和样式`);
  }

  walk(fragment, (el) => {
    if (el.tagName !== "script" || attr(el, "src")) return;
    const type = (attr(el, "type") || "").toLowerCase();
    if (type === "module" || type === "importmap" || type.startsWith("application/")) return;
    const code = (el.childNodes ?? []).map((c) => String(c.value ?? "")).join("");
    try {
      // 只编译，不运行
      new vm.Script(code);
    } catch (e) {
      problems.push(`脚本语法错误：${(e as Error).message}`);
    }
  });

  const bytes = new TextEncoder().encode(app.bodyHtml + app.styles.join("") + app.headHtml).length;
  if (bytes > LIMITS.maxAppSourceBytes) {
    problems.push(`代码大小 ${bytes} 字节，超过上限 ${LIMITS.maxAppSourceBytes} 字节`);
  }

  const required = [...new Set(plan.checks.flatMap((c) => c.hooks ?? []))];
  const missing = required.filter((h) => !new RegExp(`data-test\\s*=\\s*["']${escapeRegExp(h)}["']`).test(app.bodyHtml));
  if (missing.length) problems.push(`缺少验收要求的测试钩子：${missing.join("、")}`);

  return { ok: problems.length === 0, problems };
}
