#!/usr/bin/env node
/**
 * 把一个项目导出成种子文件（seeds/<新id>.json），并把它在数据库里标记为示例（只读）。
 * 用法：node scripts/export-seed.mjs <项目id> <新id> <展示名>
 * 前提：DATA_DIR 下的 openline.db 里有这个项目（用开发服务器跑真实流水线生成）。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [projectId, newId, displayName] = process.argv.slice(2);
if (!projectId || !newId || !displayName) {
  console.error("用法：node scripts/export-seed.mjs <项目id> <新id> <展示名>");
  process.exit(1);
}

const dataDir = process.env.DATA_DIR || "./data";
const db = new DatabaseSync(path.join(dataDir, "openline.db"));

const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
if (!project) {
  console.error(`项目不存在：${projectId}`);
  process.exit(1);
}

// 编号统一替换成新的固定编号（artifacts / versions / decisions / runs 里的外键跟着改）
const rewrite = (s) => String(s).split(projectId).join(newId);

const artifacts = db.prepare("SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at, revision").all(projectId);
const versions = db.prepare("SELECT * FROM versions WHERE project_id = ? ORDER BY number").all(projectId);
const decisions = db.prepare("SELECT * FROM decisions WHERE project_id = ? ORDER BY created_at").all(projectId);

const out = {
  project: { ...project, id: newId, name: displayName, seeded: 1 },
  artifacts: artifacts.map((a) => ({ ...a, id: rewrite(a.id), project_id: newId, run_id: a.run_id ? rewrite(a.run_id) : null })),
  versions: versions.map((v) => ({ ...v, id: rewrite(v.id), project_id: newId, spec_id: rewrite(v.spec_id), test_plan_id: rewrite(v.test_plan_id), design_id: v.design_id ? rewrite(v.design_id) : null, app_id: rewrite(v.app_id), test_report_id: v.test_report_id ? rewrite(v.test_report_id) : null })),
  decisions: decisions.map((d) => ({ ...d, id: rewrite(d.id), project_id: newId })),
};

mkdirSync("seeds", { recursive: true });
writeFileSync(path.join("seeds", `${newId}.json`), JSON.stringify(out, null, 1), "utf8");

// 数据库里的原件标记为示例并改名，避免开发服务器上出现两份
db.prepare("UPDATE projects SET seeded = 1, name = ? WHERE id = ?").run(displayName, projectId);
console.log(`已导出 seeds/${newId}.json（${artifacts.length} 份产出物、${versions.length} 个版本、${decisions.length} 条决策）`);
