import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { createRepo, type Repo } from "@/lib/db/repo";
import type { Engine, StageOutput } from "@/lib/engine/types";
import type { AppSource, Artifact, ArtifactContent, Run, TestReport } from "@/lib/types";
import { RunManager } from "./manager";
import { editArtifact, restoreVersion } from "./edits";

const apps: AppSource[] = [
  { title: "待办", styles: [], headHtml: "", bodyHtml: '<button data-test="add"></button>' },
  { title: "待办", styles: [], headHtml: "", bodyHtml: '<button data-test="add">第二版</button>' },
];
const pass: TestReport = { checks: [{ id: "c1", title: "能添加任务", status: "passed", durationMs: 3 }], runtimeErrors: [], passed: 1, total: 1 };

function fakeEngine(): Engine & { calls: number } {
  const e = { calls: 0, id: "fake" } as Engine & { calls: number };
  e.produce = async (kind): Promise<StageOutput> => {
    e.calls += 1;
    const base = { summary: `${kind} 完成`, prompt: { system: "s", prompt: "p" }, usage: { inputTokens: 1, outputTokens: 1, latencyMs: 1 } };
    if (kind === "spec") {
      return { ...base, content: { name: "待办", oneLiner: "一个待办应用", audience: "", problem: "", features: [{ id: "f1", title: "添加", description: "", criterion: "看得见" }], outOfScope: [], assumptions: [], data: [], redesign: false } };
    }
    if (kind === "test_plan") {
      return { ...base, content: { checks: [{ id: "c1", title: "能添加任务", hooks: ["add"], steps: [], expect: [{ assert: "visible", target: "[data-test=add]" }] }] } };
    }
    if (kind === "design") {
      return { ...base, content: { layout: [], components: [], dataModel: [], interactions: [], style: { palette: "", font: "", mood: "" }, decisions: [] } };
    }
    return { ...base, content: apps[Math.min(e.calls - 4, apps.length - 1)] };
  };
  return e;
}

let dir: string;
let db: ReturnType<typeof openDatabase>;
let repo: Repo;
let engine: ReturnType<typeof fakeEngine>;
let manager: RunManager;

async function waitFor(pred: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("等待超时");
}

/** 走完一次新建：关卡自动确认，验收由"浏览器"回传通过 */
async function buildTo(versionCount: number) {
  for (let n = 0; n < versionCount; n++) {
    await manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
    await waitFor(() => repo.latestRun("p1")!.status === "awaiting_client");
    const job = manager.claimTestJob(repo.latestRun("p1")!.id);
    manager.submitTestResult(repo.latestRun("p1")!.id, job.token, pass);
    await waitFor(() => repo.latestRun("p1")!.status === "completed");
  }
}

const statuses = (kind: Artifact["kind"]) => repo.listArtifacts("p1", kind).map((a) => a.status);
const kindsOf = (run: Run) => run.stages.map((s) => s.kind);

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "openline-edits-"));
  db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
  repo = createRepo(db);
  engine = fakeEngine();
  manager = new RunManager({ repo, engine: () => engine, autoContinueMs: 5, dailyTokenBudget: 1e6, maxConcurrentModelCalls: 4 });
  repo.createProject({ id: "p1", name: "新项目" });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("editArtifact", () => {
  it("改验收计划：只重跑代码并重新验收；旧代码标为已作废", async () => {
    await buildTo(1);
    const before = engine.calls;
    const plan = { checks: [{ id: "c1", title: "能添加任务", hooks: ["add"], steps: [], expect: [{ assert: "visible", target: "[data-test=add]" }] }, { id: "c2", title: "按钮上写着第二版", hooks: ["add"], steps: [], expect: [{ assert: "text", target: "[data-test=add]", value: "第二版" }] }] };
    const run = await editArtifact({ repo, manager }, "p1", "test_plan", plan, "k");
    await waitFor(() => repo.getRun(run.id)!.status === "awaiting_client");
    expect(kindsOf(repo.getRun(run.id)!)).toEqual(["code", "test_run"]);
    expect(engine.calls - before).toBe(1);
    expect(statuses("app_source")[0]).toBe("stale");
    expect(statuses("test_plan")).toEqual(["superseded", "current"]);
    expect(repo.listArtifacts("p1", "test_plan")[1].createdBy).toBe("user");
    expect(repo.listDecisions("p1").at(-1)).toMatchObject({ source: "user" });
    // 改完之后走完剩下两步，会多出一个版本
    const job2 = manager.claimTestJob(run.id);
    manager.submitTestResult(run.id, job2.token, {
      checks: [
        { id: "c1", title: "能添加任务", status: "passed", durationMs: 3 },
        { id: "c2", title: "按钮上写着第二版", status: "passed", durationMs: 3 },
      ],
      runtimeErrors: [],
      passed: 2,
      total: 2,
    });
    await waitFor(() => repo.getRun(run.id)!.status === "completed");
    expect(repo.listVersions("p1")).toHaveLength(2);
    expect(repo.activeRun("p1")).toBeNull();
  });

  it("改需求：验收计划、设计、代码都作废并重跑", async () => {
    await buildTo(1);
    const spec = { ...(repo.currentArtifacts("p1").spec!.content as ArtifactContent["spec"]), name: "改名了" };
    const run = await editArtifact({ repo, manager }, "p1", "spec", spec, "k");
    await waitFor(() => repo.getRun(run.id)!.status === "awaiting_client");
    expect(kindsOf(repo.getRun(run.id)!)).toEqual(["test_plan", "design", "code", "test_run"]);
    expect(repo.getProject("p1")!.name).toBe("改名了");
  });

  it("改代码：不调用模型，直接重新验收", async () => {
    await buildTo(1);
    const before = engine.calls;
    const run = await editArtifact({ repo, manager }, "p1", "app_source", { html: "<html><body><button data-test='add'>手改的</button></body></html>" }, "k");
    await waitFor(() => repo.getRun(run.id)!.status === "awaiting_client");
    expect(kindsOf(repo.getRun(run.id)!)).toEqual(["test_run"]);
    expect(engine.calls).toBe(before);
    expect(manager.claimTestJob(run.id).document).toContain("手改的");
  });

  it("内容不合格时拒绝，不启动运行", async () => {
    await buildTo(1);
    await expect(editArtifact({ repo, manager }, "p1", "test_plan", { checks: [] }, "k")).rejects.toMatchObject({ status: 400 });
    await expect(editArtifact({ repo, manager }, "p1", "app_source", { html: "这不是网页" }, "k")).rejects.toMatchObject({ status: 400 });
    await expect(editArtifact({ repo, manager }, "p1", "design" as never, {}, "k")).rejects.toMatchObject({ status: 400 });
    expect(repo.activeRun("p1")).toBeNull();
  });

  it("有步骤在进行时不能修改", async () => {
    await manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
    await waitFor(() => repo.latestRun("p1")!.status === "awaiting_gate");
    await expect(editArtifact({ repo, manager }, "p1", "spec", { name: "x" }, "k")).rejects.toMatchObject({ status: 409 });
  });
});

describe("restoreVersion", () => {
  it("恢复到旧版本：产出物回到那一版，不调用模型", async () => {
    await buildTo(2);
    expect(repo.listVersions("p1").map((v) => v.number)).toEqual([1, 2]);
    expect(repo.currentArtifacts("p1").app_source!.revision).toBe(2);
    const before = engine.calls;
    restoreVersion(repo, "p1", 1);
    const cur = repo.currentArtifacts("p1");
    expect(cur.app_source!.revision).toBe(1);
    expect(cur.spec!.revision).toBe(1);
    expect(statuses("app_source")).toEqual(["current", "superseded"]);
    expect(engine.calls).toBe(before);
    expect(repo.listDecisions("p1").at(-1)?.title).toContain("恢复");
    expect(() => restoreVersion(repo, "p1", 9)).toThrow(expect.objectContaining({ status: 404 }));
  });
});
