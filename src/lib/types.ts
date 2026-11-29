/**
 * 全站共享的类型。它们是平台、引擎、沙箱之间的契约（见 docs/architecture.md）。
 */

export type ArtifactKind = "spec" | "test_plan" | "design" | "app_source" | "test_report";
export type ModelStage = "spec" | "test_plan" | "design" | "code" | "fix";
export type StageKind = ModelStage | "test_run";
export type StageStatus = "pending" | "running" | "waiting" | "done" | "skipped" | "error";
export type RunStatus =
  | "queued"
  | "running"
  | "awaiting_gate"
  | "awaiting_client"
  | "awaiting_attention"
  | "completed"
  | "failed"
  | "interrupted";
export type ArtifactStatus = "current" | "stale" | "superseded";
export type CreatedBy = "engine" | "user" | "runner";

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(["completed", "failed", "interrupted"]);

/** 角色与中文名：简洁档只显示这里的中文名。 */
export const ROLE_OF: Record<StageKind, "pm" | "qa" | "architect" | "engineer" | "lead"> = {
  spec: "pm",
  test_plan: "qa",
  design: "architect",
  code: "engineer",
  fix: "engineer",
  test_run: "qa",
};
export const ROLE_NAME: Record<"pm" | "qa" | "architect" | "engineer" | "lead", string> = {
  pm: "产品经理",
  qa: "测试员",
  architect: "架构师",
  engineer: "工程师",
  lead: "负责人",
};
export const STAGE_NAME: Record<StageKind, string> = {
  spec: "需求",
  test_plan: "验收计划",
  design: "设计",
  code: "代码",
  fix: "打回修改",
  test_run: "验收执行",
};

// ---------- 验收 DSL ----------
export type Step =
  | { action: "click"; target: string }
  | { action: "type"; target: string; value: string }
  | { action: "press"; target?: string; value: string }
  | { action: "wait"; value: number };

export type Assertion =
  | { assert: "count"; target: string; value: string }
  | { assert: "text" | "value"; target: string; value: string }
  | { assert: "checked"; target: string; value: boolean }
  | { assert: "visible" | "absent"; target: string };

export interface Check {
  id: string;
  title: string;
  /** 这条检查要求代码提供的 data-test 钩子名 */
  hooks: string[];
  /** 执行这一条之前重载页面 */
  fresh?: boolean;
  steps: Step[];
  expect: Assertion[];
}
export interface TestPlan {
  checks: Check[];
}

// ---------- 其他产出物 ----------
export interface Spec {
  name: string;
  oneLiner: string;
  audience: string;
  problem: string;
  features: { id: string; title: string; description: string; criterion: string }[];
  outOfScope: string[];
  assumptions: string[];
  data: string[];
  /** 追加修改时：是否需要重做设计 */
  redesign: boolean;
}

export interface Design {
  layout: string[];
  components: { name: string; purpose: string }[];
  dataModel: { entity: string; fields: string }[];
  interactions: string[];
  style: { palette: string; font: string; mood: string };
  decisions: { title: string; choice: string; rationale: string; rejected: string }[];
}

/** 模型写的 HTML 经平台解析后的形态；最终文档由平台重新拼装（ADR-0005） */
export interface AppSource {
  title: string;
  styles: string[];
  /** 允许保留的 head 内容：meta（视口、字符集、内容安全策略除外） */
  headHtml: string;
  bodyHtml: string;
}

export interface CheckFailure {
  step: string;
  kind: "action" | "assertion" | "runtime";
  target: string;
  expected: string;
  actual: string;
  message: string;
}
export interface CheckResult {
  id: string;
  title: string;
  status: "passed" | "failed" | "error";
  failure?: CheckFailure;
  durationMs: number;
}
export interface TestReport {
  checks: CheckResult[];
  runtimeErrors: { message: string; checkId: string | null }[];
  passed: number;
  total: number;
}

// ---------- 记录 ----------
export type ArtifactContent = {
  spec: Spec;
  test_plan: TestPlan;
  design: Design;
  app_source: AppSource;
  test_report: TestReport;
};
export interface PromptRecord {
  system: string;
  prompt: string;
}
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}
export type StageErrorCode = "MODEL_TIMEOUT" | "MODEL_UNAVAILABLE" | "ARTIFACT_INVALID" | "BUDGET_EXCEEDED" | "INTERNAL";
export interface StageError {
  code: StageErrorCode;
  /** 给用户看的大白话 */
  message: string;
  retryable: boolean;
}

export interface Artifact<K extends ArtifactKind = ArtifactKind> {
  id: string;
  projectId: string;
  runId: string | null;
  kind: K;
  revision: number;
  status: ArtifactStatus;
  content: ArtifactContent[K];
  summary: string;
  prompt: PromptRecord | null;
  usage: Usage | null;
  createdBy: CreatedBy;
  createdAt: number;
}

export interface Stage {
  id: string;
  runId: string;
  kind: StageKind;
  status: StageStatus;
  summary: string;
  artifactId: string | null;
  usage: Usage | null;
  error: StageError | null;
  startedAt: number | null;
  endedAt: number | null;
}

export type Entry =
  | { type: "build"; idea: string }
  | { type: "change"; request: string }
  | { type: "rerun"; from: "spec" | "test_plan" | "app_source" }
  | { type: "retry"; fromRunId: string }
  | { type: "fix_again" }
  | { type: "accept" };

export interface Run {
  id: string;
  projectId: string;
  entry: Entry;
  status: RunStatus;
  fixCount: number;
  stages: Stage[];
  error: StageError | null;
  createdAt: number;
  finishedAt: number | null;
  /** 关卡自动继续的截止时间；关闭自动继续或不在关卡上时为空 */
  gateDeadline?: number | null;
}

export interface Version {
  id: string;
  projectId: string;
  number: number;
  specId: string;
  testPlanId: string;
  designId: string | null;
  appId: string;
  testReportId: string | null;
  acceptedBy: "tests" | "user";
  createdAt: number;
}

export type ProjectStatus = "building" | "ready" | "attention" | "failed";
export interface Project {
  id: string;
  name: string;
  oneLiner: string;
  status: ProjectStatus;
  /** 生成的应用存放在服务端的数据（key → value），都是字符串 */
  appData: Record<string, string>;
  seeded: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Decision {
  id: string;
  projectId: string;
  source: "architect" | "system" | "user";
  title: string;
  detail: string;
  createdAt: number;
}

export interface StorageOp {
  op: "set" | "remove" | "clear";
  key: string | null;
  value: string | null;
}

export interface TestJob {
  runId: string;
  token: string;
  /** 已拼装好运行时的完整 HTML 文档 */
  document: string;
  checks: Check[];
}

export type GateDecision = { action: "confirm" } | { action: "revise"; feedback: string };
export type AttentionChoice = "fix_again" | "accept";

export type RunEvent =
  | { type: "run.started"; runId: string }
  | { type: "stage.started"; runId: string; stageId: string; kind: StageKind }
  | { type: "stage.delta"; runId: string; stageId: string; chunk: string }
  | { type: "stage.completed"; runId: string; stageId: string; kind: StageKind; summary: string }
  | { type: "stage.failed"; runId: string; stageId: string; error: StageError }
  | { type: "gate.opened"; runId: string; revision: number; autoContinueAt: number | null }
  | { type: "gate.resolved"; runId: string; action: string }
  | { type: "test.job_ready"; runId: string }
  | { type: "test.progress"; runId: string; checkId: string; status: string }
  | { type: "test.completed"; runId: string; passed: number; total: number }
  | { type: "run.attention"; runId: string }
  | { type: "run.completed"; runId: string; versionId: string }
  | { type: "run.failed"; runId: string; error: StageError }
  | { type: "run.interrupted"; runId: string };
