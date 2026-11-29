import { randomUUID } from "node:crypto";
import { sourceDocument } from "@/lib/artifacts/html";
import { staticCheck } from "@/lib/artifacts/staticCheck";
import { LIMITS } from "@/lib/config";
import type { ArtifactInput, Repo } from "@/lib/db/repo";
import { EngineError, type Engine, type StageContent, type StageInput } from "@/lib/engine/types";
import type {
  AppSource,
  AttentionChoice,
  Check,
  Design,
  GateDecision,
  PromptRecord,
  Run,
  RunEvent,
  Spec,
  Stage,
  StageError,
  StageKind,
  TestPlan,
  TestReport,
  Usage,
  Version,
  ArtifactKind,
} from "@/lib/types";
import { nextAfterTest, planStages } from "./plan";

/**
 * 编排：一个阶段循环加两个等待点（关卡、浏览器验收）（docs/architecture.md 5.1、5.2）。
 * 这里没有任何 IO。模型、数据库、等待都通过 Ports 注入，所以整个流程可以在内存里测完。
 */

export interface Ports {
  engine: Engine;
  repo: Repo;
  emit(event: RunEvent): void;
  /** 打开需求确认卡。这一侧负责发出 gate.opened（只有它知道是否自动继续、何时到期）。 */
  openGate(runId: string, spec: Spec, revision: number, canRevise: boolean): Promise<GateDecision>;
  waitForAttention(runId: string): Promise<AttentionChoice>;
  /** 在用户的浏览器里执行验收。拼装文档和令牌由这一侧负责。 */
  runInBrowser(runId: string, input: { app: AppSource; checks: Check[] }): Promise<TestReport>;
  /** 记账。超出预算时抛 EngineError（BUDGET_EXCEEDED）。 */
  onUsage?(usage: Usage): Promise<void>;
}

/** 发布完成后用来结束整个流程的内部信号 */
class Halt extends Error {}

const ZERO: Usage = { inputTokens: 0, outputTokens: 0, latencyMs: 0 };
const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  latencyMs: a.latencyMs + b.latencyMs,
});

function toStageError(e: unknown): StageError {
  if (e instanceof EngineError) return { code: e.code, message: e.message, retryable: e.retryable };
  return { code: "INTERNAL", message: "这一步出了个意外错误，可以重试。", retryable: true };
}

/** 给用户看的一句话验收结论 */
export function reportLine(r: TestReport): string {
  const failed = r.total - r.passed;
  return failed ? `${r.passed} 项通过，${failed} 项没有通过` : `${r.passed} 项检查全部通过`;
}

const failedTitles = (r: TestReport) =>
  r.checks.filter((c) => c.status !== "passed").map((c) => c.title).join("、");

/** 浏览器回传的报告按计划对齐：缺的检查算未通过，数字重新数一遍 */
export function alignReport(plan: TestPlan, raw: TestReport): TestReport {
  const byId = new Map((raw.checks ?? []).map((c) => [c.id, c]));
  const checks = plan.checks.map((c) => {
    const r = byId.get(c.id);
    return r
      ? { ...r, title: c.title }
      : {
          id: c.id,
          title: c.title,
          status: "failed" as const,
          failure: { step: "-", kind: "action" as const, target: "", expected: "这条检查被执行", actual: "没有收到结果", message: "没有收到这条检查的结果" },
          durationMs: 0,
        };
  });
  return {
    checks,
    runtimeErrors: Array.isArray(raw.runtimeErrors) ? raw.runtimeErrors : [],
    passed: checks.filter((c) => c.status === "passed").length,
    total: checks.length,
  };
}

/** 代码没过静态检查时合成的报告：不进浏览器，直接进入打回 */
function staticFailReport(plan: TestPlan, problems: string[]): TestReport {
  const actual = problems.join("；");
  return {
    checks: plan.checks.map((c) => ({
      id: c.id,
      title: c.title,
      status: "failed" as const,
      failure: { step: "静态检查", kind: "action" as const, target: "", expected: "代码通过静态检查", actual, message: actual },
      durationMs: 0,
    })),
    runtimeErrors: [],
    passed: 0,
    total: plan.checks.length,
  };
}

export async function executeRun(initial: Run, ports: Ports): Promise<void> {
  const { repo } = ports;
  const run: Run = structuredClone(initial);
  const now = () => Date.now();
  const emit = ports.emit;
  const P = run.projectId;

  if (!run.stages.length) {
    const prev = run.entry.type === "retry" ? repo.getRun(run.entry.fromRunId) : null;
    const stages = planStages(run.entry, prev);
    run.stages = stages.map((kind) => ({
      id: randomUUID(),
      runId: run.id,
      kind,
      status: "pending",
      summary: "",
      artifactId: null,
      usage: null,
      error: null,
      startedAt: null,
      endedAt: null,
    }));
  }

  const persist = () =>
    repo.updateRun(run.id, { status: run.status, fixCount: run.fixCount, stages: run.stages, error: run.error, finishedAt: run.finishedAt });
  const current = () => repo.currentArtifacts(P);
  /** 某种产出物的最新一版，不管它是不是现行：改代码时上一版仍然有用 */
  const latest = (kind: ArtifactKind) => repo.listArtifacts(P, kind).at(-1);
  const decide = (source: "architect" | "system" | "user", title: string, detail: string) =>
    repo.addDecision({ id: randomUUID(), projectId: P, source, title, detail, createdAt: now() });
  const source = () => {
    const e = run.entry.type === "retry" ? repo.getRun(run.entry.fromRunId)?.entry : run.entry;
    return e ?? run.entry;
  };

  /** 引擎的输入：上游产出物一律取最新一版，有就按"修改"做，没有就按"新建"做 */
  const inputFor = (): StageInput => {
    const e = source();
    const spec = latest("spec");
    const testPlan = latest("test_plan");
    const design = latest("design");
    return {
      mode: spec ? "update" : "create",
      idea: e.type === "build" ? e.idea : undefined,
      request: e.type === "change" ? e.request : undefined,
      spec: spec?.content as Spec | undefined,
      testPlan: testPlan?.content as TestPlan | undefined,
      design: design?.content as Design | undefined,
    };
  };

  const insertAfter = (anchor: Stage | StageKind, ...kinds: StageKind[]) => {
    const idx = typeof anchor === "string" ? run.stages.map((s) => s.kind).lastIndexOf(anchor) : run.stages.indexOf(anchor);
    run.stages.splice(
      Math.max(idx, 0) + 1,
      0,
      ...kinds.map((kind) => ({ id: randomUUID(), runId: run.id, kind, status: "pending" as const, summary: "", artifactId: null, usage: null, error: null, startedAt: null, endedAt: null })),
    );
  };

  const saveEngineArtifact = (stage: Stage, kind: ArtifactKind, content: StageContent, out: { summary: string }, usage: Usage, prompt: PromptRecord | null) =>
    repo.saveArtifact({ projectId: P, runId: run.id, kind, content, summary: out.summary, prompt, usage, createdBy: "engine" } as ArtifactInput);

  const finish = (stage: Stage, artifactId: string, summary: string, usage: Usage | null) => {
    stage.status = "done";
    stage.artifactId = artifactId;
    stage.summary = summary;
    stage.usage = usage;
    stage.endedAt = now();
    persist();
    emit({ type: "stage.completed", runId: run.id, stageId: stage.id, kind: stage.kind, summary });
  };

  const release = (acceptedBy: Version["acceptedBy"]) => {
    const c = current();
    if (!c.spec || !c.test_plan || !c.app_source) throw new EngineError("INTERNAL", "还缺少必要的内容，现在不能发布。", false);
    const version: Version = {
      id: randomUUID(),
      projectId: P,
      number: repo.listVersions(P).length + 1,
      specId: c.spec.id,
      testPlanId: c.test_plan.id,
      designId: c.design?.id ?? null,
      appId: c.app_source.id,
      testReportId: c.test_report?.id ?? null,
      acceptedBy,
      createdAt: now(),
    };
    repo.createVersion(version);
    repo.updateProject(P, { status: acceptedBy === "tests" ? "ready" : "attention" });
    run.status = "completed";
    run.finishedAt = now();
    persist();
    emit({ type: "run.completed", runId: run.id, versionId: version.id });
    throw new Halt();
  };

  const failRun = (stage: Stage | null, err: StageError) => {
    if (stage) {
      stage.status = "error";
      stage.error = err;
      stage.endedAt = now();
      emit({ type: "stage.failed", runId: run.id, stageId: stage.id, error: err });
    }
    run.status = "failed";
    run.error = err;
    run.finishedAt = now();
    persist();
    emit({ type: "run.failed", runId: run.id, error: err });
  };

  run.status = "running";
  persist();
  emit({ type: "run.started", runId: run.id });

  if (run.entry.type === "accept") {
    try {
      release("user");
    } catch (e) {
      if (!(e instanceof Halt)) failRun(null, toStageError(e));
    }
    return;
  }

  const doSpec = async (stage: Stage) => {
    let feedback: string | undefined;
    let revisions = 0;
    let usage = ZERO;
    let prompt: PromptRecord | null = null;
    let artifactId = "";
    let summary = "";
    for (;;) {
      const prev = latest("spec");
      const out = await ports.engine.produce("spec", { ...inputFor(), spec: prev?.content as Spec | undefined, feedback });
      await ports.onUsage?.(out.usage);
      usage = addUsage(usage, out.usage);
      prompt = out.prompt;
      const art = saveEngineArtifact(stage, "spec", out.content, out, usage, prompt);
      artifactId = art.id;
      summary = out.summary;

      if (run.entry.type !== "build") break;

      run.status = "awaiting_gate";
      persist();
      const decision = await ports.openGate(run.id, art.content as Spec, art.revision, revisions < LIMITS.maxGateRevisions);
      emit({ type: "gate.resolved", runId: run.id, action: decision.action });
      if (decision.action === "confirm") {
        decide("system", "你确认了需求", `需求第 ${art.revision} 版。`);
        break;
      }
      decide("user", "你要求修改需求", decision.feedback);
      feedback = decision.feedback;
      revisions += 1;
      run.status = "running";
      stage.status = "running";
      persist();
    }

    // 关卡上可能被直接改过字段：以库里现行的需求为准
    const specNow = (current().spec?.content ?? latest("spec")?.content) as Spec;
    repo.updateProject(P, { name: specNow.name, oneLiner: specNow.oneLiner });
    finish(stage, artifactId, summary, usage);

    if (run.entry.type === "change" && specNow.redesign && !run.stages.some((s) => s.kind === "design")) insertAfter("test_plan", "design");
  };

  const doModel = async (stage: Stage) => {
    const kind = stage.kind as "test_plan" | "design";
    const prev = latest(kind);
    const input = inputFor();
    if (kind === "test_plan") input.testPlan = prev?.content as TestPlan | undefined;
    if (kind === "design") input.design = prev?.content as Design | undefined;
    const out = await ports.engine.produce(kind, input);
    await ports.onUsage?.(out.usage);
    const art = saveEngineArtifact(stage, kind, out.content, out, out.usage, out.prompt);
    finish(stage, art.id, out.summary, out.usage);
    if (kind === "design") {
      for (const d of (out.content as Design).decisions) {
        decide("architect", d.title, `选择：${d.choice}。理由：${d.rationale}。没有选：${d.rejected}`);
      }
    }
  };

  const doCode = async (stage: Stage) => {
    const isFix = stage.kind === "fix";
    const kind = stage.kind as "code" | "fix";
    const prevApp = latest("app_source");
    const lastReport = latest("test_report");
    const input: StageInput = {
      ...inputFor(),
      mode: isFix || prevApp ? "update" : "create",
      appHtml: prevApp ? sourceDocument(prevApp.content as AppSource) : undefined,
      report: isFix ? (lastReport?.content as TestReport | undefined) : undefined,
    };
    const out = await ports.engine.produce(kind, input, (chunk) =>
      emit({ type: "stage.delta", runId: run.id, stageId: stage.id, chunk }),
    );
    await ports.onUsage?.(out.usage);
    const app = out.content as AppSource;
    if (new TextEncoder().encode(app.bodyHtml + app.styles.join("")).length > LIMITS.maxAppSourceBytes) {
      throw new EngineError("ARTIFACT_INVALID", "生成的代码太大了，请重试。");
    }
    const art = saveEngineArtifact(stage, "app_source", app, out, out.usage, out.prompt);
    finish(stage, art.id, out.summary, out.usage);
  };

  const doTest = async (stage: Stage) => {
    const c = current();
    const plan = c.test_plan?.content as TestPlan | undefined;
    const app = c.app_source?.content as AppSource | undefined;
    if (!plan || !app) throw new EngineError("INTERNAL", "找不到要验收的代码或验收计划。", false);

    const check = staticCheck(app, plan);
    let raw: TestReport;
    if (!check.ok) {
      raw = staticFailReport(plan, check.problems);
    } else {
      stage.status = "waiting";
      run.status = "awaiting_client";
      persist();
      raw = await ports.runInBrowser(run.id, { app, checks: plan.checks });
      run.status = "running";
    }
    const report = alignReport(plan, raw);

    const art = repo.saveArtifact({
      projectId: P,
      runId: run.id,
      kind: "test_report",
      content: report,
      summary: reportLine(report),
      prompt: null,
      usage: null,
      createdBy: "runner",
    } as ArtifactInput);
    finish(stage, art.id, reportLine(report), null);
    emit({ type: "test.completed", runId: run.id, passed: report.passed, total: report.total });

    const next = nextAfterTest(report, run.fixCount);
    if (next === "release") release("tests");

    if (next === "fix") {
      run.fixCount += 1;
      decide("system", "验收没有全部通过，已打回工程师", failedTitles(report));
      insertAfter(stage, "fix", "test_run");
      return;
    }

    run.status = "awaiting_attention";
    persist();
    emit({ type: "run.attention", runId: run.id });
    const choice = await ports.waitForAttention(run.id);
    if (choice === "fix_again") {
      run.fixCount += 1;
      run.status = "running";
      decide("user", "你选择了再修一轮", failedTitles(report));
      insertAfter(stage, "fix", "test_run");
      return;
    }
    decide("user", "你接受了没有全部通过的版本", failedTitles(report));
    release("user");
  };

  const handlers: Record<StageKind, (stage: Stage) => Promise<void>> = {
    spec: doSpec,
    test_plan: doModel,
    design: doModel,
    code: doCode,
    fix: doCode,
    test_run: doTest,
  };

  for (let i = 0; i < run.stages.length; i++) {
    const stage = run.stages[i];
    if (stage.status === "done") continue;
    stage.status = "running";
    stage.startedAt = now();
    run.status = "running";
    persist();
    emit({ type: "stage.started", runId: run.id, stageId: stage.id, kind: stage.kind });
    try {
      await handlers[stage.kind](stage);
    } catch (e) {
      if (e instanceof Halt) return;
      failRun(stage, toStageError(e));
      return;
    }
  }
}
