import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * 示例项目（需求 FR-13）：开发时用真实流水线生成，导出成种子文件；
 * 服务第一次启动（库里一个项目都没有）时导入。示例是只读的，想改先复制（ADR-0008）。
 */

interface SeedFile {
  project: {
    id: string;
    name: string;
    one_liner: string;
    status: string;
    app_data: string;
    created_at: number;
    updated_at: number;
  };
  artifacts: {
    id: string;
    project_id: string;
    run_id: string | null;
    kind: string;
    revision: number;
    status: string;
    content: string;
    summary: string;
    prompt: string | null;
    usage: string | null;
    created_by: string;
    created_at: number;
  }[];
  versions: {
    id: string;
    project_id: string;
    number: number;
    spec_id: string;
    test_plan_id: string;
    design_id: string | null;
    app_id: string;
    test_report_id: string | null;
    accepted_by: string;
    created_at: number;
  }[];
  decisions: {
    id: string;
    project_id: string;
    source: string;
    title: string;
    detail: string;
    created_at: number;
  }[];
}

export function importSeeds(db: DatabaseSync, seedsDir: string): { imported: string[] } {
  if (!existsSync(seedsDir)) return { imported: [] };
  const count = db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number | bigint };
  if (Number(count.n) > 0) return { imported: [] };

  const files = readdirSync(seedsDir).filter((f) => f.endsWith(".json")).sort();
  for (const file of files) {
    const data = JSON.parse(readFileSync(path.join(seedsDir, file), "utf8")) as SeedFile;
    const p = data.project;
    db.prepare(
      "INSERT INTO projects (id, name, one_liner, status, app_data, seeded, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(p.id, p.name, p.one_liner, p.status, p.app_data, 1, p.created_at, p.updated_at);
    for (const a of data.artifacts) {
      db.prepare(
        "INSERT INTO artifacts (id, project_id, run_id, kind, revision, status, content, summary, prompt, usage, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(a.id, a.project_id, a.run_id, a.kind, a.revision, a.status, a.content, a.summary, a.prompt, a.usage, a.created_by, a.created_at);
    }
    for (const v of data.versions ?? []) {
      db.prepare(
        "INSERT INTO versions (id, project_id, number, spec_id, test_plan_id, design_id, app_id, test_report_id, accepted_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ).run(v.id, v.project_id, v.number, v.spec_id, v.test_plan_id, v.design_id, v.app_id, v.test_report_id, v.accepted_by, v.created_at);
    }
    for (const d of data.decisions ?? []) {
      db.prepare(
        "INSERT INTO decisions (id, project_id, source, title, detail, created_at) VALUES (?,?,?,?,?,?)",
      ).run(d.id, d.project_id, d.source, d.title, d.detail, d.created_at);
    }
  }
  return { imported: files };
}
