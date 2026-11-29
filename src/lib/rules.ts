/**
 * 分层依赖规则（docs/architecture.md 第 3 章）。由 src/lib/architecture.test.ts 对真实源码强制执行。
 * 每一条匹配的是"导入路径"。
 */

/** 编排层是纯逻辑：不能碰文件、网络、数据库、模型、框架服务 */
export const ORCHESTRATION_FORBIDDEN: RegExp[] = [
  /^node:(fs|net|http|https|sqlite|child_process|dgram|worker_threads)\b/,
  /^next\//,
  /(^|\/)(db|model|runs|guardrails|server)\//,
];

/** 界面只能通过 /api 访问服务端 */
export const UI_FORBIDDEN: RegExp[] = [/^@\/lib\/(model|engine|db|runs)\//];

// 静态导入（跳过"只引入类型"的 import type）、转发的导出、动态导入
const IMPORT =
  /import\s(?!type\b)(?:[\w$*{},\s]+?\s+from\s+)?["']([^"']+)["']|export\s+(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s+from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

/** 返回代码里违反规则的导入路径（去重，按出现顺序） */
export function findForbiddenImports(code: string, patterns: RegExp[]): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (spec && patterns.some((p) => p.test(spec)) && !out.includes(spec)) out.push(spec);
  }
  return out;
}
