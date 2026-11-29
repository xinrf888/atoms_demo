import { describe, expect, it } from "vitest";
import type { Run, Stage, StageKind } from "@/lib/types";
import { headline, isRunActive, progressOf, randomId, stageLine } from "./present";

/** 不懂代码的人不该在这些话里看到的东西（需求文档第 8 章） */
const JARGON = /workspace|\/api\/|\.md|\.json|\.tsx?|\.html|plan confirmed|json|token|schema|prompt|`/i;

function stage(kind: StageKind, status: Stage["status"], patch: Partial<Stage> = {}): Stage {
  return { id: kind, runId: "r", kind, status, summary: "", artifactId: null, usage: null, error: null, startedAt: 1, endedAt: 2, ...patch };
}

function run(status: Run["status"], stages: Stage[]): Run {
  return { id: "r", projectId: "p", entry: { type: "build", idea: "x" }, status, fixCount: 0, stages, error: null, createdAt: 1, finishedAt: null };
}

const KINDS: StageKind[] = ["spec", "test_plan", "design", "code", "fix", "test_run"];

describe("stageLine", () => {
  it("每一步在进行中都有一句不带术语的大白话，并带着角色名", () => {
    for (const k of KINDS) {
      const line = stageLine(stage(k, "running"));
      expect(line.state).toBe("running");
      expect(line.text).not.toMatch(JARGON);
      expect(line.who.length).toBeGreaterThan(1);
    }
  });

  it("做完后显示这一步自己的摘要", () => {
    expect(stageLine(stage("spec", "done", { summary: "产品经理已经把你的想法整理成了需求" })).text).toBe("产品经理已经把你的想法整理成了需求");
    expect(stageLine(stage("test_run", "done", { summary: "5 项检查全部通过" })).who).toBe("测试员");
  });

  it("出错时说人话；等待浏览器时提醒保持页面打开", () => {
    const err = stageLine(stage("design", "error", { error: { code: "MODEL_TIMEOUT", message: "模型这次响应得太慢了，可以重试。", retryable: true } }));
    expect(err.text).toBe("模型这次响应得太慢了，可以重试。");
    expect(err.state).toBe("error");
    const wait = stageLine(stage("test_run", "waiting"));
    expect(wait.state).toBe("waiting");
    expect(wait.text).toContain("页面");
  });
});

describe("headline", () => {
  it("按运行状态给出一句话", () => {
    expect(headline(run("queued", []))!.text).toContain("排队");
    expect(headline(run("awaiting_gate", [stage("spec", "running")]))!.text).toContain("确认");
    expect(headline(run("awaiting_client", [stage("test_run", "waiting")]))!.text).toContain("验收");
    expect(headline(run("awaiting_attention", [stage("test_run", "done")]))!.text).toContain("决定");
    expect(headline(run("completed", []))!.text).toContain("完成");
    const failed = run("failed", [stage("code", "error", { error: { code: "INTERNAL", message: "出错了", retryable: true } })]);
    failed.error = { code: "INTERNAL", message: "出错了", retryable: true };
    expect(headline(failed)!.text).toBe("出错了");
    expect(headline(run("interrupted", []))!.text).toContain("中断");
    expect(headline(run("running", [stage("spec", "done"), stage("test_plan", "running")]))!.text).toContain("怎样才算做完");
    expect(headline(null)).toBeNull();
  });
});

describe("isRunActive / progressOf", () => {
  it("未结束的状态算进行中", () => {
    for (const s of ["queued", "running", "awaiting_gate", "awaiting_client", "awaiting_attention"] as const) expect(isRunActive(run(s, []))).toBe(true);
    for (const s of ["completed", "failed", "interrupted"] as const) expect(isRunActive(run(s, []))).toBe(false);
    expect(isRunActive(null)).toBe(false);
  });

  it("进度按做完的步骤算，打回的轮次不重复计入主线", () => {
    const r = run("running", [stage("spec", "done"), stage("test_plan", "done"), stage("design", "done"), stage("code", "running"), stage("test_run", "pending")]);
    expect(progressOf(r)).toEqual({ done: 3, total: 5 });
    const loop = { ...run("running", [stage("spec", "done"), stage("test_plan", "done"), stage("design", "done"), stage("code", "done"), stage("test_run", "done"), stage("fix", "running"), stage("test_run", "pending")]), fixCount: 1 };
    expect(progressOf(loop)).toEqual({ done: 4, total: 5 });
    // 等用户确认需求时，需求这一步其实已经做完了
    expect(progressOf(run("awaiting_gate", [stage("spec", "running"), stage("test_plan", "pending")]))).toEqual({ done: 1, total: 2 });
    expect(progressOf(null)).toBeNull();
  });
});

describe("randomId", () => {
  it("用 getRandomValues 生成 32 位十六进制编号（HTTP 下没有 randomUUID）", () => {
    const id = randomId((n) => new Uint8Array(n).fill(7));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).toBe("07".repeat(16));
  });
});
