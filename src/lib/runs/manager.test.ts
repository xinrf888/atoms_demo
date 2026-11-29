import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { createRepo, type Repo } from "@/lib/db/repo";
import type { Engine, StageInput, StageOutput } from "@/lib/engine/types";
import type { AppSource, RunEvent, TestReport } from "@/lib/types";
import { HttpError } from "@/lib/server/http";
import { RunManager } from "./manager";

const goodApp: AppSource = { title: "待办", styles: [], headHtml: "", bodyHtml: '<button data-test="add"></button>' };
const pass: TestReport = { checks: [{ id: "c1", title: "能添加任务", status: "passed", durationMs: 3 }], runtimeErrors: [], passed: 1, total: 1 };

function fakeEngine(): Engine & { calls: number } {
  const e = {
    calls: 0,
    id: "fake",
    async produce(kind: string): Promise<StageOutput> {
      e.calls += 1;
      const base = { summary: `${kind} 完成`, prompt: { system: "s", prompt: "p" }, usage: { inputTokens: 100, outputTokens: 50, latencyMs: 1 } };
      if (kind === "spec") {
        return { ...base, content: { name: "待办", oneLiner: "一个待办应用", audience: "", problem: "", features: [{ id: "f1", title: "添加", description: "", criterion: "看得见" }], outOfScope: [], assumptions: [], data: [], redesign: false } };
      }
      if (kind === "test_plan") {
        return { ...base, content: { checks: [{ id: "c1", title: "能添加任务", hooks: ["add"], steps: [], expect: [{ assert: "visible", target: "[data-test=add]" }] }] } };
      }
      if (kind === "design") {
        return { ...base, content: { layout: [], components: [], dataModel: [], interactions: [], style: { palette: "", font: "", mood: "" }, decisions: [] } };
      }
      return { ...base, content: goodApp };
    },
  };
  return e;
}

async function setup(opts: { autoContinue?: boolean; autoContinueMs?: number; budget?: number; maxConcurrent?: number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "openline-mgr-"));
  const db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
  const repo: Repo = createRepo(db);
  const engine = fakeEngine();
  const events: RunEvent[] = [];
  const manager = new RunManager({
    repo,
    engine: () => engine,
    autoContinueMs: opts.autoContinueMs ?? 20,
    dailyTokenBudget: opts.budget ?? 1_000_000,
    maxConcurrentModelCalls: opts.maxConcurrent ?? 2,
  });
  manager.onEvent((e) => events.push(e));
  repo.createProject({ id: "p1", name: "新项目" });
  repo.createProject({ id: "seed", name: "示例", seeded: true });
  return { dir, db, repo, engine, events, manager, close: () => ((db as unknown as { close: () => void }).close(), rmSync(dir, { recursive: true, force: true })) };
}

const waitFor = async (pred: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("等待超时");
};

describe("RunManager", () => {
  it("自动继续打开时，关卡到期后自己往下走，直到发布", async () => {
    const h = await setup();
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
      await waitFor(() => h.repo.getRun(h.repo.latestRun("p1")!.id)!.status === "awaiting_client");
      const run = h.repo.latestRun("p1")!;
      const job = h.manager.claimTestJob(run.id);
      expect(job.document).toContain("__OPENLINE_SEED__");
      expect(job.checks[0].id).toBe("c1");
      h.manager.submitTestResult(run.id, job.token, pass);
      await waitFor(() => h.repo.getRun(run.id)!.status === "completed");
      expect(h.repo.listVersions("p1")).toHaveLength(1);
      expect(h.events.map((e) => e.type)).toEqual(
        expect.arrayContaining(["run.started", "gate.opened", "gate.resolved", "test.job_ready", "test.completed", "run.completed"]),
      );
    } finally {
      h.close();
    }
  });

  it("自动继续关掉时，关卡一直等用户确认", async () => {
    const h = await setup();
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_gate");
      await new Promise((r) => setTimeout(r, 80));
      expect(h.repo.latestRun("p1")!.status).toBe("awaiting_gate");
      h.manager.resolveGate(h.repo.latestRun("p1")!.id, { action: "confirm" });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_client");
    } finally {
      h.close();
    }
  });

  it("同一个项目同时只能有一个运行；示例项目不能开始运行", async () => {
    const h = await setup();
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
      await expect(h.manager.startRun("p1", { type: "build", idea: "再来" }, "k", { autoContinue: false })).rejects.toMatchObject({ status: 409 });
      await expect(h.manager.startRun("seed", { type: "build", idea: "x" }, "k2", { autoContinue: false })).rejects.toMatchObject({ name: "SeededProjectError" });
    } finally {
      h.close();
    }
  });

  it("验收任务可以重复领取，但令牌只有一个，结果只接受一次", async () => {
    const h = await setup();
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_client");
      const run = h.repo.latestRun("p1")!;
      const a = h.manager.claimTestJob(run.id);
      const b = h.manager.claimTestJob(run.id);
      expect(b.token).toBe(a.token);
      expect(() => h.manager.submitTestResult(run.id, "伪造的令牌", pass)).toThrow(expect.objectContaining({ status: 409 }));
      h.manager.submitTestResult(run.id, a.token, pass);
      expect(() => h.manager.submitTestResult(run.id, a.token, pass)).toThrow(expect.objectContaining({ status: 409 }));
      await waitFor(() => h.repo.getRun(run.id)!.status === "completed");
    } finally {
      h.close();
    }
  });

  it("回传的报告格式不对时拒绝", async () => {
    const h = await setup();
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_client");
      const run = h.repo.latestRun("p1")!;
      const job = h.manager.claimTestJob(run.id);
      expect(() => h.manager.submitTestResult(run.id, job.token, { hello: "world" } as never)).toThrow(expect.objectContaining({ status: 400 }));
    } finally {
      h.close();
    }
  });

  it("全站输出超过当日预算后，运行以额度不足结束", async () => {
    const h = await setup({ budget: 120 });
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
      await waitFor(() => ["failed", "completed"].includes(h.repo.latestRun("p1")!.status));
      const run = h.repo.latestRun("p1")!;
      expect(run.status).toBe("failed");
      expect(run.error?.code).toBe("BUDGET_EXCEEDED");
      expect(run.stages.filter((s) => s.status === "done")).toHaveLength(3);
    } finally {
      h.close();
    }
  });

  it("没有浏览器来领取时，一直停在等待验收", async () => {
    const h = await setup({ autoContinueMs: 5 });
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: true });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_client");
      await new Promise((r) => setTimeout(r, 60));
      expect(h.repo.latestRun("p1")!.status).toBe("awaiting_client");
    } finally {
      h.close();
    }
  });

  it("服务重启后，没做完的运行被标为已中断", async () => {
    const h = await setup({ autoContinue: false });
    try {
      await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_gate");
      // 模拟重启：用同一个数据库新建一个管理器
      const m2 = new RunManager({ repo: h.repo, engine: () => h.engine, autoContinueMs: 5, dailyTokenBudget: 1e6, maxConcurrentModelCalls: 2 });
      m2.recoverInterrupted();
      const run = h.repo.latestRun("p1")!;
      expect(run.status).toBe("interrupted");
      expect(run.error?.retryable).toBe(true);
    } finally {
      h.close();
    }
  });

  it("同时占用模型的调用不超过上限", async () => {
    const h = await setup({ maxConcurrent: 1 });
    let inflight = 0;
    let peak = 0;
    const base = h.engine;
    const slow: Engine = {
      id: "slow",
      async produce(kind, input) {
        inflight += 1;
        peak = Math.max(peak, inflight);
        await new Promise((r) => setTimeout(r, 15));
        inflight -= 1;
        return base.produce(kind as never, input as StageInput);
      },
    };
    const m = new RunManager({ repo: h.repo, engine: () => slow, autoContinueMs: 5, dailyTokenBudget: 1e6, maxConcurrentModelCalls: 1 });
    try {
      h.repo.createProject({ id: "p2", name: "第二个" });
      await m.startRun("p1", { type: "build", idea: "a" }, "k1", { autoContinue: true });
      await m.startRun("p2", { type: "build", idea: "b" }, "k2", { autoContinue: true });
      await waitFor(() => [h.repo.latestRun("p1")!.status, h.repo.latestRun("p2")!.status].every((s) => s === "awaiting_client"));
      expect(peak).toBe(1);
    } finally {
      h.close();
    }
  });
});

describe("关卡修订上限（I1）", () => {
  it("改满 3 次之后，再点改一下被拒绝，确认不受影响", async () => {
    const h = await setup({ autoContinue: false });
    try {
      const run = await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
      await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_gate");
      const settle = () => new Promise((r) => setTimeout(r, 40));
      for (let i = 0; i < 3; i++) {
        await settle(); // 状态先落库、关卡条目随后注册；等这个极小的窗口
        h.manager.resolveGate(run.id, { action: "revise", feedback: `改 ${i + 1}` });
        await waitFor(() => h.repo.latestRun("p1")!.status === "awaiting_gate");
      }
      await settle();
      expect(() => h.manager.resolveGate(run.id, { action: "revise", feedback: "第 4 次" })).toThrow(expect.objectContaining({ status: 409 }));
      h.manager.resolveGate(run.id, { action: "confirm" });
      // 确认后立刻进入下一阶段；假引擎很快，"running" 可能一闪而过
      await waitFor(() => ["running", "awaiting_client"].includes(h.repo.latestRun("p1")!.status));
    } finally {
      h.close();
    }
  });
});

describe("同一访客同时只能有一个运行（M1）", () => {
  it("第二个项目上的运行被拒绝", async () => {
    const h = await setup({ autoContinue: false });
    try {
      h.repo.createProject({ id: "p2", name: "第二个" });
      await h.manager.startRun("p1", { type: "build", idea: "a" }, "k", { autoContinue: false });
      await expect(h.manager.startRun("p2", { type: "build", idea: "b" }, "k", { autoContinue: false })).rejects.toMatchObject({ status: 429 });
    } finally {
      h.close();
    }
  });
});

describe("订阅", () => {
  it("订阅者能收到之后发出的事件；关闭后不再收到", async () => {
    const h = await setup({ autoContinue: false });
    try {
      const run = await h.manager.startRun("p1", { type: "build", idea: "做一个待办清单" }, "k", { autoContinue: false });
      const sub = h.manager.subscribe(run.id);
      const got: RunEvent[] = [];
      const pumping = (async () => {
        for await (const e of sub.events) got.push(e);
      })();
      await waitFor(() => h.repo.getRun(run.id)!.status === "awaiting_gate");
      sub.close();
      await pumping;
      h.manager.resolveGate(run.id, { action: "confirm" });
      await new Promise((r) => setTimeout(r, 30));
      expect(got.length).toBeGreaterThan(0);
      expect(got.every((e) => e.runId === run.id)).toBe(true);
      expect(got.some((e) => e.type === "gate.resolved")).toBe(false);
      expect(() => h.manager.claimTestJob("不存在的运行")).toThrow(HttpError);
    } finally {
      h.close();
    }
  });
});
