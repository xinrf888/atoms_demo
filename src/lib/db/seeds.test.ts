import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection";
import { migrate } from "./migrations";
import { importSeeds } from "./seeds";

let dir: string;
let db: ReturnType<typeof openDatabase>;

const rows = {
  project: { id: "seed-x", name: "示例", one_liner: "", status: "ready", app_data: "{}", seeded: 1, created_at: 1, updated_at: 2 },
  artifacts: [
    { id: "a1", project_id: "seed-x", run_id: null, kind: "spec", revision: 1, status: "superseded", content: "{}", summary: "", prompt: null, usage: null, created_by: "engine", created_at: 1 },
    { id: "a2", project_id: "seed-x", run_id: null, kind: "spec", revision: 2, status: "current", content: "{}", summary: "", prompt: null, usage: null, created_by: "engine", created_at: 2 },
    { id: "a3", project_id: "seed-x", run_id: null, kind: "app_source", revision: 1, status: "current", content: "{}", summary: "", prompt: null, usage: null, created_by: "engine", created_at: 3 },
    { id: "a4", project_id: "seed-x", run_id: null, kind: "test_report", revision: 1, status: "current", content: "{}", summary: "", prompt: null, usage: null, created_by: "runner", created_at: 4 },
  ],
  versions: [{ id: "v1", project_id: "seed-x", number: 1, spec_id: "a2", test_plan_id: "a2", design_id: null, app_id: "a3", test_report_id: "a4", accepted_by: "tests", created_at: 5 }],
  decisions: [{ id: "d1", project_id: "seed-x", source: "architect", title: "数据存本地", detail: "", created_at: 3 }],
};

function seedFile(name: string) {
  mkdirSync(path.join(dir, "seeds"), { recursive: true });
  writeFileSync(path.join(dir, "seeds", name), JSON.stringify(rows), "utf8");
}

beforeEach(() => {
  dir = mkdtempDir();
  db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
});

function mkdtempDir(): string {
  return path.join(tmpdir(), "openline-seeds-" + Math.random().toString(36).slice(2));
}

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("importSeeds", () => {
  it("库里没有项目时导入种子文件", () => {
    seedFile("seed-x.json");
    const { imported } = importSeeds(db, path.join(dir, "seeds"));
    expect(imported).toEqual(["seed-x.json"]);
    const p = db.prepare("SELECT * FROM projects WHERE id = 'seed-x'").get() as { name: string; seeded: number };
    expect(p.name).toBe("示例");
    expect(p.seeded).toBe(1);
    const statuses = (db.prepare("SELECT status FROM artifacts WHERE project_id = 'seed-x' ORDER BY created_at").all() as { status: string }[]).map((r) => r.status);
    expect(statuses).toEqual(["superseded", "current", "current", "current"]);
    const v = db.prepare("SELECT COUNT(*) AS n FROM versions WHERE project_id = 'seed-x'").get() as { n: number };
    expect(v.n).toBe(1);
    const d = db.prepare("SELECT title FROM decisions WHERE project_id = 'seed-x'").get() as { title: string };
    expect(d.title).toBe("数据存本地");
  });

  it("库里已有项目时什么都不导入", () => {
    db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('mine', '我的', 1, 1)").run();
    seedFile("seed-x.json");
    expect(importSeeds(db, path.join(dir, "seeds")).imported).toEqual([]);
  });

  it("没有种子目录时安静返回", () => {
    expect(importSeeds(db, path.join(dir, "nope")).imported).toEqual([]);
  });
});
