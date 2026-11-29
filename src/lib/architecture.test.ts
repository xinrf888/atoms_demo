import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { UI_FORBIDDEN, ORCHESTRATION_FORBIDDEN, findForbiddenImports } from "./rules";

/**
 * 分层依赖规则（docs/architecture.md 第 3 章）。
 * 用测试而不是 lint 配置来强制：跨平台，也不会误伤别的文件。
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readTree(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const ent of readdirSync(dir)) {
    if (ent === "node_modules" || ent.endsWith(".test.ts")) continue;
    const full = path.join(dir, ent);
    if (statSync(full).isDirectory()) readTree(full, out);
    else if (/\.(ts|tsx)$/.test(ent)) out[path.relative(src, full).replace(/\\/g, "/")] = readFileSync(full, "utf8");
  }
  return out;
}

describe("findForbiddenImports", () => {
  it("能找出被禁止的导入，放过允许的", () => {
    const bad = 'import x from "node:fs";\nimport { repo } from "@/lib/db/repo";\nexport const ok = 1;';
    expect(findForbiddenImports(bad, ORCHESTRATION_FORBIDDEN)).toEqual(["node:fs", "@/lib/db/repo"]);
    expect(findForbiddenImports('import { planStages } from "./plan";', ORCHESTRATION_FORBIDDEN)).toEqual([]);
  });

  it("只引入类型的导入不算依赖（编译后不存在）", () => {
    expect(findForbiddenImports('import type { Repo } from "@/lib/db/repo";', ORCHESTRATION_FORBIDDEN)).toEqual([]);
    expect(findForbiddenImports('import { type Repo } from "@/lib/db/repo";', ORCHESTRATION_FORBIDDEN)).toEqual(["@/lib/db/repo"]);
  });
});

describe("分层依赖", () => {
  const files = readTree(src);

  it("编排层不导入有 IO 的模块", () => {
    const offenders = Object.entries(files)
      .filter(([f]) => f.startsWith("lib/orchestration/"))
      .flatMap(([f, code]) => findForbiddenImports(code, ORCHESTRATION_FORBIDDEN).map((m) => `${f} → ${m}`));
    expect(offenders).toEqual([]);
  });

  it("界面只通过 /api 访问服务端", () => {
    const offenders = Object.entries(files)
      .filter(([f]) => (f.startsWith("app/") && !f.startsWith("app/api/")) || f.startsWith("components/"))
      .flatMap(([f, code]) => findForbiddenImports(code, UI_FORBIDDEN).map((m) => `${f} → ${m}`));
    expect(offenders).toEqual([]);
  });
});
