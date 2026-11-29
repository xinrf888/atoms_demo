import { describe, expect, it } from "vitest";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { createRepo, type Repo } from "@/lib/db/repo";
import type { Engine, StageInput, StageOutput } from "@/lib/engine/types";
import type { AppSource, AttentionChoice, Design, Entry, GateDecision, Run, RunEvent, Spec, StageKind, TestPlan, TestReport } from "@/lib/types";
import { executeRun, type Ports } from "./execute";

const spec: Spec = {
  name: "待办清单",
  oneLiner: "一个简单的待办应用",
  audience: "想理清每天要做的事的人",
  problem: "事情多了容易漏",
  features: [{ id: "f1", title: "添加任务", description: "输入后回车添加", criterion: "输入文字后列表里出现这条任务" }],
  outOfScope: [],
  assumptions: [],
  data: [],
  redesign: false,
};
const plan: TestPlan = {
  checks: [{ id: "c1", title: "能添加任务", hooks: ["add"], steps: [], expect: [{ assert: "visible", target: "[data-test=add]" }] }],
};
const design: Design = {
  layout: [],
  components: [],
  dataModel: [],
  interactions: [],
  style: { palette: "", font: "", mood: "" },
  decisions: [{ title: "数据存本地", choice: "localStorage", rationale: "简单", rejected: "服务端数据库" }],
};
const goodApp: AppSource = { title: "待办清单", styles: [], headHtml: "", bodyHtml: '<button data-test="add"></button>' };
/** 缺少验收要求的钩子，会被静态检查拦下 */
const badApp: AppSource = { ...goodApp, bodyHtml: "<button></button>" };
const pass: TestReport = { checks: [{ id: "c1", title: "能添加任务", status: "passed", durationMs: 5 }], runtimeErrors: [], passed: 1, total: 1 };
const fail: TestReport = {
  checks: [
    {
      id: "c1",
      title: "能添加任务",
      status: "failed",
      failure: { step: "0", kind: "assertion", target: "[data-test=add]", expected: "可见", actual: "不可见", message: "找不到元素" },
      durationMs: 5,
    },
  ],
  runtimeErrors: [],
  passed: 0,
  total: 1,
};
const BUILD: Entry = { type: "build", idea: "做一个待办清单" };

function mkEngine(opts: { specs?: Spec[]; apps?: AppSource[]; failAt?: StageKind } = {}) {
  const calls: { kind: string; input: StageInput }[] = [];
  const countOf = (kind: string) => calls.filter((c) => c.kind === kind).length;
  const engine: Engine = {
    id: "fake",
    async produce(kind, input) {
      calls.push({ kind, input });
      if (kind === opts.failAt) throw new Error("模型调用失败");
      const base = { summary: `${kind} 完成`, prompt: { system: "s", prompt: "p" }, usage: { inputTokens: 10, outputTokens: 5, latencyMs: 1 } };
      if (kind === "spec") {
        const nth = Math.min(countOf("spec") - 1, (opts.specs?.length ?? 1) - 1);
        const s = opts.specs ? opts.specs[nth] : spec;
        return { ...base, content: s } as StageOutput;
      }
      if (kind === "test_plan") return { ...base, content: plan } as StageOutput;
      if (kind === "design") return { ...base, content: design } as StageOutput;
      const nth = Math.min(countOf("code") + countOf("fix") - 1, (opts.apps?.length ?? 1) - 1);
      return { ...base, content: opts.apps ? opts.apps[nth] : goodApp } as StageOutput;
    },
  };
  return { engine, calls, countOf };
}

async function harness(
  opts: {
    entry?: Entry;
    gates?: GateDecision[];
    attention?: AttentionChoice[];
    reports?: TestReport[];
    engine?: ReturnType<typeof mkEngine>;
    prev?: Run;
    /** 先放好一套现状（用于"接受"这种不调用模型的入口） */
    withArtifacts?: boolean;
  } = {},
) {
  const db = openDatabase(":memory:");
  migrate(db);
  const repo: Repo = createRepo(db);
  repo.createProject({ id: "p1", name: "新项目" });
  const P = "p1";
  if (opts.prev) repo.createRun(opts.prev);
  if (opts.withArtifacts) {
    for (const [kind, content] of [
      ["spec", spec],
      ["test_plan", plan],
      ["app_source", goodApp],
      ["test_report", fail],
    ] as const) {
      repo.saveArtifact({ projectId: P, runId: null, kind, content, summary: "", prompt: null, usage: null, createdBy: kind === "test_report" ? "runner" : "engine" });
    }
  }
  const run: Run = { id: "r1", projectId: P, entry: opts.entry ?? BUILD, status: "queued", fixCount: 0, stages: [], error: null, createdAt: 1, finishedAt: null };
  repo.createRun(run);

  const events: RunEvent[] = [];
  const gates: { revision: number; canRevise: boolean }[] = [];
  const browser: unknown[] = [];
  const mk = opts.engine ?? mkEngine();
  const ports: Ports = {
    engine: mk.engine,
    repo,
    emit: (e) => events.push(e),
    openGate: async (id, _spec, revision, canRevise) => {
      gates.push({ revision, canRevise });
      events.push({ type: "gate.opened", runId: id, revision, autoContinueAt: null });
      return opts.gates?.shift() ?? { action: "confirm" };
    },
    waitForAttention: async () => opts.attention?.shift() ?? "accept",
    runInBrowser: async (_id, input) => {
      browser.push(input);
      return opts.reports?.shift() ?? pass;
    },
  };
  await executeRun(repo.getRun("r1")!, ports);
  return { repo, run: repo.getRun("r1")!, events, gates, browser, calls: mk.calls, countOf: mk.countOf };
}

const kinds = (run: Run) => run.stages.map((s) => s.kind);

describe("executeRun 主流程", () => {
  it("依次产出五种产出物和一个版本，状态为已完成", async () => {
    const h = await harness();
    expect(h.run.status).toBe("completed");
    expect(kinds(h.run)).toEqual(["spec", "test_plan", "design", "code", "test_run"]);
    expect(h.run.stages.every((s) => s.status === "done")).toBe(true);
    const cur = h.repo.currentArtifacts("p1");
    expect(Object.keys(cur).sort()).toEqual(["app_source", "design", "spec", "test_plan", "test_report"]);
    const versions = h.repo.listVersions("p1");
    expect(versions).toHaveLength(1);
    expect(versions[0].acceptedBy).toBe("tests");
    expect(h.repo.getProject("p1")!.name).toBe("待办清单");
    expect(h.events.filter((e) => e.type === "stage.completed")).toHaveLength(5);
    expect(h.events.at(-1)).toMatchObject({ type: "run.completed", versionId: versions[0].id });
    expect(h.repo.listDecisions("p1").some((d) => d.source === "architect" && d.title === "数据存本地")).toBe(true);
    expect(h.calls[0].input).toMatchObject({ mode: "create", idea: "做一个待办清单" });
  });
});

describe("关卡", () => {
  it("'改一下'会带着反馈重跑需求，再出一次关卡", async () => {
    const h = await harness({ gates: [{ action: "revise", feedback: "加一个统计" }, { action: "confirm" }] });
    expect(h.countOf("spec")).toBe(2);
    expect(h.calls[1].input).toMatchObject({ mode: "update", feedback: "加一个统计" });
    expect(h.gates.map((g) => g.revision)).toEqual([1, 2]);
    expect(h.events.filter((e) => e.type === "gate.opened")).toHaveLength(2);
    expect(h.run.stages[0].status).toBe("done");
  });

  it("修改三次之后只允许确认", async () => {
    const h = await harness({
      gates: [
        { action: "revise", feedback: "a" },
        { action: "revise", feedback: "b" },
        { action: "revise", feedback: "c" },
        { action: "confirm" },
      ],
    });
    expect(h.gates.map((g) => g.canRevise)).toEqual([true, true, true, false]);
    expect(h.countOf("spec")).toBe(4);
    expect(h.run.status).toBe("completed");
  });

  it("追加修改不过关卡；标记了布局大改时插入设计", async () => {
    const h = await harness({
      entry: { type: "change", request: "加一个统计" },
      engine: mkEngine({ specs: [{ ...spec, redesign: true }] }),
      withArtifacts: true,
    });
    expect(h.gates).toHaveLength(0);
    expect(kinds(h.run)).toEqual(["spec", "test_plan", "design", "code", "test_run"]);
    expect(h.calls[0].input).toMatchObject({ mode: "update", request: "加一个统计" });
  });

  it("追加修改没有标记布局大改时不做设计", async () => {
    const h = await harness({ entry: { type: "change", request: "改个颜色" }, withArtifacts: true });
    expect(kinds(h.run)).toEqual(["spec", "test_plan", "code", "test_run"]);
  });
});

describe("验收与打回", () => {
  it("静态检查不过：不进浏览器，合成失败的报告并打回；修好后通过", async () => {
    const h = await harness({ engine: mkEngine({ apps: [badApp, goodApp] }) });
    expect(h.browser).toHaveLength(1);
    expect(kinds(h.run)).toEqual(["spec", "test_plan", "design", "code", "test_run", "fix", "test_run"]);
    expect(h.run.status).toBe("completed");
    expect((h.repo.listArtifacts("p1", "test_report")[0].content as TestReport).checks[0].failure?.message).toContain("add");
  });

  it("两轮打回仍不过就交给用户决定；再修一轮后通过", async () => {
    const h = await harness({ reports: [fail, fail, fail, pass], attention: ["fix_again"] });
    expect(h.browser).toHaveLength(4);
    expect(h.countOf("fix")).toBe(3);
    expect(h.run.fixCount).toBe(3);
    expect(h.run.status).toBe("completed");
    expect(h.events.some((e) => e.type === "run.attention")).toBe(true);
    const fixCall = h.calls.find((c) => c.kind === "fix")!;
    expect(fixCall.input).toMatchObject({ mode: "update", report: { passed: 0 } });
    expect(fixCall.input.appHtml).toContain('<button data-test="add">');
  });

  it("用户接受未全部通过的版本", async () => {
    const h = await harness({ reports: [fail, fail, fail], attention: ["accept"] });
    expect(h.run.status).toBe("completed");
    expect(h.repo.listVersions("p1")[0].acceptedBy).toBe("user");
    expect(h.repo.getProject("p1")!.status).toBe("attention");
    expect(h.browser).toHaveLength(3);
  });

  it("浏览器回传的报告缺了某条检查时，按未通过处理", async () => {
    const partial: TestReport = { checks: [], runtimeErrors: [], passed: 0, total: 0 };
    const h = await harness({ reports: [partial, partial, partial] });
    const first = h.repo.listArtifacts("p1", "test_report")[0].content as TestReport;
    expect(first.total).toBe(1);
    expect(first.checks[0].status).toBe("failed");
  });
});

describe("失败与恢复", () => {
  it("引擎抛错：阶段标记出错，运行失败，带上可重试的错误", async () => {
    const h = await harness({ engine: mkEngine({ failAt: "design" }) });
    expect(h.run.status).toBe("failed");
    const failed = h.run.stages.find((s) => s.kind === "design")!;
    expect(failed.status).toBe("error");
    expect(failed.error?.retryable).toBe(true);
    expect(h.events.at(-1)).toMatchObject({ type: "run.failed" });
    // 出错之后排在后面的阶段保持未开始
    expect(h.run.stages.at(-1)).toMatchObject({ kind: "test_run", status: "pending" });
    expect(h.browser).toHaveLength(0);
  });

  it("重试：从上一次失败的阶段接着做", async () => {
    const mk = (id: string, kind: StageKind, status: Run["stages"][number]["status"]): Run["stages"][number] => ({
      id,
      runId: "old",
      kind,
      status,
      summary: "",
      artifactId: null,
      usage: null,
      error: null,
      startedAt: 1,
      endedAt: 2,
    });
    const prev: Run = {
      id: "old",
      projectId: "p1",
      entry: BUILD,
      status: "failed",
      fixCount: 0,
      stages: [mk("s1", "spec", "done"), mk("s2", "test_plan", "error"), mk("s3", "design", "pending"), mk("s4", "code", "pending"), mk("s5", "test_run", "pending")],
      error: null,
      createdAt: 0,
      finishedAt: 2,
    };
    const h = await harness({ entry: { type: "retry", fromRunId: "old" }, prev, withArtifacts: true });
    expect(kinds(h.run)).toEqual(["test_plan", "design", "code", "test_run"]);
    expect(h.countOf("spec")).toBe(0);
    expect(h.calls[0].input.idea).toBe("做一个待办清单");
    expect(h.run.status).toBe("completed");
  });

  it("'接受'入口：不调用模型，直接把现状发布成版本", async () => {
    const h = await harness({ entry: { type: "accept" }, withArtifacts: true });
    expect(h.calls).toHaveLength(0);
    expect(h.run.status).toBe("completed");
    const v = h.repo.listVersions("p1")[0];
    expect(v.acceptedBy).toBe("user");
    expect(v.testReportId).not.toBeNull();
  });

  it("现状缺少必要产出物时不能发布", async () => {
    const h = await harness({ entry: { type: "accept" } });
    expect(h.run.status).toBe("failed");
    expect(h.repo.listVersions("p1")).toHaveLength(0);
  });
});
