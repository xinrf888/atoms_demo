import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Artifact, Run, Stage } from "@/lib/types";
import { openDatabase } from "./connection";
import { migrate } from "./migrations";
import { SeededProjectError, createRepo, type Repo } from "./repo";

let dir: string;
let db: DatabaseSync;
let repo: Repo;

const P = "p1";

function artifact(kind: Artifact["kind"], content: Artifact["content"] = { name: "x" } as never, projectId = P): Omit<Artifact, "id" | "revision" | "status" | "createdAt"> {
  return { projectId, runId: "r1", kind, content, summary: "", prompt: null, usage: null, createdBy: "engine" };
}

function run(id: string, status: Run["status"], stages: Stage[] = []): Run {
  return { id, projectId: P, entry: { type: "build", idea: "做一个待办清单" }, status, fixCount: 0, stages, error: null, createdAt: 1, finishedAt: null };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "openline-db-"));
  db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
  repo = createRepo(db);
  repo.createProject({ id: P, name: "待办" });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("项目", () => {
  it("建项目并取回", () => {
    const p = repo.getProject(P);
    expect(p?.name).toBe("待办");
    expect(p?.status).toBe("building");
    expect(p?.appData).toEqual({});
    expect(repo.getProject("nope")).toBeNull();
  });

  it("更新名称、状态和应用数据", () => {
    repo.updateProject(P, { name: "新名字", status: "ready", appData: { tasks: "[]" } });
    const p = repo.getProject(P)!;
    expect(p.name).toBe("新名字");
    expect(p.status).toBe("ready");
    expect(p.appData).toEqual({ tasks: "[]" });
  });
});

describe("运行", () => {
  it("运行的状态和阶段整体存取", () => {
    const stage: Stage = {
      id: "s1",
      runId: "r1",
      kind: "spec",
      status: "done",
      summary: "ok",
      artifactId: "a1",
      usage: null,
      error: null,
      startedAt: 1,
      endedAt: 2,
    };
    repo.createRun(run("r1", "running", [stage]));
    repo.updateRun("r1", { status: "completed", fixCount: 2, finishedAt: 9 });
    const got = repo.getRun("r1")!;
    expect(got.status).toBe("completed");
    expect(got.fixCount).toBe(2);
    expect(got.finishedAt).toBe(9);
    expect(got.stages[0].kind).toBe("spec");
    expect(got.entry).toEqual({ type: "build", idea: "做一个待办清单" });
  });

  it("只把未结束的运行当作进行中；取最近一条", () => {
    repo.createRun(run("r1", "completed"));
    expect(repo.activeRun(P)).toBeNull();
    repo.createRun(run("r2", "running"));
    expect(repo.activeRun(P)?.id).toBe("r2");
    expect(repo.latestRun(P)?.id).toBe("r2");
    expect(repo.nonTerminalRuns().map((r) => r.id)).toEqual(["r2"]);
  });
});

describe("产出物", () => {
  it("保存两个同种产出物后，只有最新的是现行，修订号递增", () => {
    const a = repo.saveArtifact(artifact("spec") as Artifact);
    const b = repo.saveArtifact(artifact("spec") as Artifact);
    expect(a.revision).toBe(1);
    expect(b.revision).toBe(2);
    const all = repo.listArtifacts(P, "spec");
    expect(all.map((x) => x.status)).toEqual(["superseded", "current"]);
    expect(repo.currentArtifacts(P).spec?.revision).toBe(2);
  });

  it("markStale 把指定的下游标为已作废", () => {
    repo.saveArtifact(artifact("spec") as Artifact);
    repo.saveArtifact(artifact("test_plan") as Artifact);
    repo.saveArtifact(artifact("design") as Artifact);
    repo.markStale(P, ["test_plan", "design", "app_source"]);
    const cur = repo.currentArtifacts(P);
    expect(cur.spec?.status).toBe("current");
    expect(cur.test_plan).toBeUndefined();
    expect(cur.design).toBeUndefined();
    expect(repo.listArtifacts(P, "test_plan")[0].status).toBe("stale");
  });
});

describe("版本与决策", () => {
  it("版本按编号列出，决策按时间列出", () => {
    repo.createVersion({ id: "v2", projectId: P, number: 2, specId: "s", testPlanId: "t", designId: null, appId: "a", testReportId: "r", acceptedBy: "tests", createdAt: 20 });
    repo.createVersion({ id: "v1", projectId: P, number: 1, specId: "s", testPlanId: "t", designId: null, appId: "a", testReportId: "r", acceptedBy: "user", createdAt: 10 });
    expect(repo.listVersions(P).map((v) => v.number)).toEqual([1, 2]);
    repo.addDecision({ id: "d1", projectId: P, source: "system", title: "关卡已确认", detail: "", createdAt: 5 });
    expect(repo.listDecisions(P)[0].title).toBe("关卡已确认");
  });
});

describe("示例项目只读", () => {
  it("示例项目上的写操作被拒绝，读取照常", () => {
    repo.createProject({ id: "seed", name: "示例", seeded: true });
    expect(() => repo.createRun(run("r9", "queued"))).not.toThrow();
    expect(() => repo.createRun({ ...run("r9", "queued"), projectId: "seed" })).toThrow(SeededProjectError);
    expect(() => repo.saveArtifact(artifact("spec", undefined, "seed") as Artifact)).toThrow(SeededProjectError);
    expect(() => repo.updateProject("seed", { name: "改" })).toThrow(SeededProjectError);
    expect(repo.getProject("seed")?.seeded).toBe(true);
  });

  it("复制示例得到一个可以修改的副本", () => {
    repo.createProject({ id: "seed", name: "示例", seeded: true });
    repo.saveArtifactDirect(artifact("spec", undefined, "seed") as Artifact);
    const copy = repo.copyProject("seed", "copy1");
    expect(copy.seeded).toBe(false);
    expect(copy.name).toContain("示例");
    expect(repo.currentArtifacts("copy1").spec).toBeDefined();
    expect(() => repo.updateProject("copy1", { name: "我的副本" })).not.toThrow();
  });
});

describe("用量", () => {
  it("同一来源同一天的运行次数和 token 累加；全局只看输出", () => {
    repo.addRunCount("ip", "2026-11-29");
    repo.addRunCount("ip", "2026-11-29");
    repo.addUsage("ip", "2026-11-29", 100, 50);
    repo.addUsage("ip", "2026-11-29", 10, 5);
    expect(repo.usageOf("ip", "2026-11-29")).toEqual({ runs: 2, inputTokens: 110, outputTokens: 55 });
    expect(repo.usageOf("ip", "2026-11-30")).toEqual({ runs: 0, inputTokens: 0, outputTokens: 0 });
    expect(repo.dayOutputTokens("2026-11-29")).toBe(55);
  });
});
