import { describe, expect, it } from "vitest";
import type { Run, Stage, TestReport } from "@/lib/types";
import { downstreamOf, nextAfterTest, planStages } from "./plan";

function stage(kind: Stage["kind"], status: Stage["status"]): Stage {
  return { id: `${kind}-${Math.random()}`, runId: "r", kind, status, summary: "", artifactId: null, usage: null, error: null, startedAt: 1, endedAt: 2 };
}

function prev(stages: Stage[]): Run {
  return { id: "prev", projectId: "p", entry: { type: "build", idea: "做一个待办清单" }, status: "failed", fixCount: 0, stages, error: null, createdAt: 1, finishedAt: 2 };
}

function report(passed: number, total: number): TestReport {
  return { checks: [], runtimeErrors: [], passed, total };
}

describe("planStages", () => {
  it("新建：需求 → 验收计划 → 设计 → 代码 → 验收执行", () => {
    expect(planStages({ type: "build", idea: "做一个待办清单" })).toEqual(["spec", "test_plan", "design", "code", "test_run"]);
  });

  it("追加修改：更新需求和验收计划后改代码，设计按需插入", () => {
    expect(planStages({ type: "change", request: "加一个统计" })).toEqual(["spec", "test_plan", "code", "test_run"]);
  });

  it("改了需求：从验收计划起重跑", () => {
    expect(planStages({ type: "rerun", from: "spec" })).toEqual(["test_plan", "design", "code", "test_run"]);
  });

  it("改了验收计划：只重跑代码", () => {
    expect(planStages({ type: "rerun", from: "test_plan" })).toEqual(["code", "test_run"]);
  });

  it("改了代码：只重新验收", () => {
    expect(planStages({ type: "rerun", from: "app_source" })).toEqual(["test_run"]);
  });

  it("再修一轮 / 接受", () => {
    expect(planStages({ type: "fix_again" })).toEqual(["fix", "test_run"]);
    expect(planStages({ type: "accept" })).toEqual([]);
  });

  it("重试：从上一次运行里第一个没完成的阶段开始", () => {
    const p = prev([stage("spec", "done"), stage("test_plan", "error"), stage("design", "pending"), stage("code", "pending"), stage("test_run", "pending")]);
    expect(planStages({ type: "retry", fromRunId: "prev" }, p)).toEqual(["test_plan", "design", "code", "test_run"]);
  });

  it("重试：验收执行中被打断时，接着做验收并保留打回的余地", () => {
    const p = prev([stage("spec", "done"), stage("test_plan", "done"), stage("design", "done"), stage("code", "done"), stage("test_run", "done"), stage("fix", "done"), stage("test_run", "error")]);
    expect(planStages({ type: "retry", fromRunId: "prev" }, p)).toEqual(["test_run", "fix"]);
  });

  it("重试但没有上一次运行的记录时，只重新验收", () => {
    expect(planStages({ type: "retry", fromRunId: "x" })).toEqual(["test_run"]);
  });
});

describe("nextAfterTest", () => {
  it("全部通过就发布", () => {
    expect(nextAfterTest(report(5, 5), 0)).toBe("release");
  });

  it("有不通过且打回不足两轮就打回", () => {
    expect(nextAfterTest(report(4, 5), 0)).toBe("fix");
    expect(nextAfterTest(report(4, 5), 1)).toBe("fix");
  });

  it("两轮打回后仍不通过就交给用户决定", () => {
    expect(nextAfterTest(report(4, 5), 2)).toBe("attention");
  });
});

describe("downstreamOf", () => {
  it("改需求作废验收计划、设计和代码", () => {
    expect(downstreamOf("spec")).toEqual(["test_plan", "design", "app_source"]);
  });

  it("改验收计划只作废代码；改代码不作废任何东西", () => {
    expect(downstreamOf("test_plan")).toEqual(["app_source"]);
    expect(downstreamOf("app_source")).toEqual([]);
  });
});
