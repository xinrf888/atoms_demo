import { randomUUID } from "node:crypto";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { buildPreviewDocument } from "@/lib/artifacts/document";
import { TestReportSchema } from "@/lib/artifacts/schemas";
import { getConfig, dayKey } from "@/lib/config";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { importSeeds } from "@/lib/db/seeds";
import { createRepo, type Repo } from "@/lib/db/repo";
import { EngineError, type Engine } from "@/lib/engine/types";
import { createTeamPipeline } from "@/lib/engine/teamPipeline";
import { createAnthropicCompatClient } from "@/lib/model";
import type { AppSource, AttentionChoice, Check, GateDecision, Run, RunEvent, Spec, TestJob, TestReport } from "@/lib/types";
import { TERMINAL_RUN_STATUSES } from "@/lib/types";
import { executeRun, type Ports } from "@/lib/orchestration/execute";
import { HttpError } from "@/lib/server/http";

/**
 * 运行管理器：把编排需要的 Ports 接到真实世界（模型、数据库、等待点、事件流）。
 * 编排本身不知道这些；这里知道。一个进程里只有一个实例（见 getManager）。
 */

export interface ManagerOptions {
  repo: Repo;
  engine: () => Engine;
  /** 关卡自动继续的毫秒数 */
  autoContinueMs?: number;
  dailyTokenBudget: number;
  /** 全站同时占用模型的调用数 */
  maxConcurrentModelCalls: number;
}

interface GateEntry {
  resolve(d: GateDecision): void;
  timer: NodeJS.Timeout | null;
  /** 还允许几次"改一下"；编排层传进来，这里强制执行（FR-03） */
  canRevise: boolean;
}
interface AttentionEntry {
  resolve(c: AttentionChoice): void;
}
interface JobEntry {
  job: TestJob;
  resolve(r: TestReport): void;
  reject(e: unknown): void;
}

export class RunManager {
  readonly repo: Repo;
  private readonly gates = new Map<string, GateEntry>();
  private readonly attentions = new Map<string, AttentionEntry>();
  private readonly jobs = new Map<string, JobEntry>();
  private readonly listeners = new Map<string, Set<(e: RunEvent) => void>>();
  private readonly everyone: Array<(e: RunEvent) => void> = [];
  /** 同一访客正在进行中的运行（NFR-06：同时 1 次） */
  private readonly visitorRuns = new Map<string, string>();
  private readonly autoByRun = new Map<string, boolean>();
  private inflight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly opts: ManagerOptions) {
    this.repo = opts.repo;
  }

  /** 监听所有运行的事件（写日志、测试里收集） */
  onEvent(fn: (e: RunEvent) => void): () => void {
    this.everyone.push(fn);
    return () => {
      const i = this.everyone.indexOf(fn);
      if (i >= 0) this.everyone.splice(i, 1);
    };
  }

  private emit(runId: string, event: RunEvent): void {
    for (const fn of this.listeners.get(runId) ?? []) fn(event);
    for (const fn of this.everyone) fn(event);
  }

  /** 实时事件流。页面加载时的状态靠快照（getRun），这里只推之后发生的事。 */
  subscribe(runId: string): { events: AsyncIterable<RunEvent>; close(): void } {
    const queue: RunEvent[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const fn = (e: RunEvent) => {
      queue.push(e);
      wake?.();
    };
    const set = this.listeners.get(runId) ?? new Set();
    set.add(fn);
    this.listeners.set(runId, set);
    async function* gen(): AsyncIterable<RunEvent> {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    }
    return {
      events: gen(),
      close: () => {
        closed = true;
        set.delete(fn);
        wake?.();
      },
    };
  }

  /** 验收执行时的进度（浏览器逐条回报） */
  progress(runId: string, checkId: string, status: string): void {
    this.emit(runId, { type: "test.progress", runId, checkId, status });
  }

  async startRun(projectId: string, entry: Run["entry"], visitor: string, o: { autoContinue?: boolean } = {}): Promise<Run> {
    if (!this.repo.getProject(projectId)) throw new HttpError(404, "NOT_FOUND", "这个项目不存在。");
    if (this.repo.activeRun(projectId)) throw new HttpError(409, "CONFLICT", "这个项目还有步骤在进行，等它结束再试。");
    const mine = this.visitorRuns.get(visitor);
    if (mine && this.repo.getRun(mine) && !TERMINAL_RUN_STATUSES.has(this.repo.getRun(mine)!.status))
      throw new HttpError(429, "RATE_LIMITED", "你有一个生成还在进行，等它完成再开始下一个。");
    const run: Run = {
      id: randomUUID(),
      projectId,
      entry,
      status: "queued",
      fixCount: 0,
      stages: [],
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
    };
    this.repo.createRun(run); // 示例项目会在这里被拒绝
    this.visitorRuns.set(visitor, run.id);
    this.autoByRun.set(run.id, o.autoContinue ?? true);
    this.repo.updateProject(projectId, { status: "building" });
    void this.execute(run.id, visitor);
    return run;
  }

  /** 同时占用模型的调用有上限：先领号，用完叫下一个 */
  private async acquire(): Promise<void> {
    if (this.inflight < this.opts.maxConcurrentModelCalls) {
      this.inflight += 1;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
    this.inflight += 1;
  }

  private release(): void {
    this.inflight -= 1;
    this.waiters.shift()?.();
  }

  private async execute(runId: string, visitor: string): Promise<void> {
    const base = this.opts.engine();
    const budget = this.opts.dailyTokenBudget;
    const engine: Engine = {
      id: base.id,
      produce: async (kind, input, onDelta) => {
        await this.acquire();
        try {
          // 调用之前先看全站预算，免得这一轮就把额度花超
          if (this.repo.dayOutputTokens(dayKey(Date.now())) >= budget) {
            throw new EngineError("BUDGET_EXCEEDED", "今天的生成额度已经用完了。已有的项目和示例仍然可以查看。", false);
          }
          return await base.produce(kind, input, onDelta);
        } finally {
          this.release();
        }
      },
    };
    const ports: Ports = {
      engine,
      repo: this.repo,
      emit: (e) => this.emit(runId, e),
      openGate: (id, spec, revision, canRevise) => this.openGate(id, spec, revision, canRevise),
      waitForAttention: (id) => this.waitForAttention(id),
      runInBrowser: (id, input) => this.runInBrowser(id, input),
      onUsage: async (u) => this.repo.addUsage(visitor, dayKey(Date.now()), u.inputTokens, u.outputTokens),
    };
    try {
      await executeRun(this.repo.getRun(runId)!, ports);
    } catch (e) {
      console.error("[openline] 运行异常结束", runId, e);
      const run = this.repo.getRun(runId);
      if (run && !TERMINAL_RUN_STATUSES.has(run.status)) {
        this.repo.updateRun(runId, { status: "failed", error: { code: "INTERNAL", message: "服务器出了个意外错误，可以重试。", retryable: true }, finishedAt: Date.now() });
      }
    } finally {
      const g = this.gates.get(runId);
      if (g?.timer) clearTimeout(g.timer);
      this.gates.delete(runId);
      this.attentions.delete(runId);
      this.jobs.delete(runId);
      this.autoByRun.delete(runId);
      if (this.visitorRuns.get(visitor) === runId) this.visitorRuns.delete(visitor);
    }
  }

  private openGate(runId: string, _spec: Spec, revision: number, canRevise = true): Promise<GateDecision> {
    return new Promise<GateDecision>((resolve) => {
      const entry: GateEntry = { resolve, timer: null, canRevise };
      this.gates.set(runId, entry);
      const ms = this.opts.autoContinueMs ?? 20_000;
      const auto = this.autoByRun.get(runId) ?? true;
      const autoContinueAt = auto ? Date.now() + ms : null;
      // 截止时间也存进运行里：页面刷新后还能显示倒计时
      this.repo.updateRun(runId, { gateDeadline: autoContinueAt });
      this.emit(runId, { type: "gate.opened", runId, revision, autoContinueAt });
      if (auto) entry.timer = setTimeout(() => this.resolveGate(runId, { action: "confirm" }), ms);
    });
  }

  resolveGate(runId: string, decision: GateDecision): void {
    const entry = this.gates.get(runId);
    if (!entry) throw new HttpError(409, "CONFLICT", "现在没有等你确认的需求。");
    if (decision.action === "revise" && !entry.canRevise)
      throw new HttpError(409, "CONFLICT", "已经改过 3 次需求了，请从给出的版本里选一个，或在完成后继续提修改。");
    if (entry.timer) clearTimeout(entry.timer);
    this.gates.delete(runId);
    this.repo.updateRun(runId, { gateDeadline: null });
    entry.resolve(decision);
  }

  private waitForAttention(runId: string): Promise<AttentionChoice> {
    return new Promise<AttentionChoice>((resolve) => {
      this.attentions.set(runId, { resolve });
      // 用户可能隔很久才回来：这一步不限时
    });
  }

  resolveAttention(runId: string, choice: AttentionChoice): void {
    const entry = this.attentions.get(runId);
    if (!entry) throw new HttpError(409, "CONFLICT", "现在没有等你决定的事。");
    this.attentions.delete(runId);
    entry.resolve(choice);
  }

  /** 拼好文档、生成令牌，然后等浏览器来领 */
  private runInBrowser(runId: string, input: { app: AppSource; checks: Check[] }): Promise<TestReport> {
    return new Promise<TestReport>((resolve, reject) => {
      const run = this.repo.getRun(runId);
      const project = run ? this.repo.getProject(run.projectId) : null;
      if (!run || !project) return reject(new Error("运行或项目不存在"));
      const token = randomUUID();
      const job: TestJob = {
        runId,
        token,
        document: buildPreviewDocument(input.app, project.appData),
        checks: input.checks,
      };
      this.jobs.set(runId, { job, resolve, reject });
      this.emit(runId, { type: "test.job_ready", runId });
    });
  }

  /** 浏览器领取验收任务。同一个任务的令牌不变，页面刷新后可以再来领。 */
  claimTestJob(runId: string): TestJob {
    const entry = this.jobs.get(runId);
    if (!entry) throw new HttpError(409, "CONFLICT", "这个运行现在没有等待执行的验收。");
    return entry.job;
  }

  /** 浏览器回传结果：格式要合法、令牌要一致、只接受一次 */
  submitTestResult(runId: string, token: string, raw: unknown): void {
    const parsed = TestReportSchema.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", "验收结果的格式不对。");
    const entry = this.jobs.get(runId);
    if (!entry || entry.job.token !== token) throw new HttpError(409, "CONFLICT", "验收结果已经被提交过，或者令牌不对。");
    this.jobs.delete(runId);
    entry.resolve(parsed.data as TestReport);
  }

  /** 进程启动时调用：没做完的运行标为已中断 */
  recoverInterrupted(): void {
    const now = Date.now();
    for (const run of this.repo.nonTerminalRuns()) {
      this.repo.updateRun(run.id, {
        status: "interrupted",
        error: { code: "INTERNAL", message: "服务重启了，这一步没有做完，可以重试。", retryable: true },
        finishedAt: now,
      });
    }
  }
}

/** 整个进程只有一个管理器；开发模式热更新后也还是同一个 */
export function getManager(): RunManager {
  const g = globalThis as { __openlineManager?: RunManager; __openlineDb?: DatabaseSync };
  if (g.__openlineManager) return g.__openlineManager;
  const cfg = getConfig();
  const db = openDatabase(path.join(cfg.dataDir, "openline.db"));
  migrate(db);
  importSeeds(db, path.join(process.cwd(), "seeds"));
  const repo = createRepo(db);
  // 探针结论：默认模式下模型先思考，首字要等一两分钟，还会挤占 token 上限；所有阶段都关闭思考
  const model = createAnthropicCompatClient({
    baseUrl: cfg.modelBaseUrl,
    apiKey: cfg.modelApiKey,
    model: cfg.modelName,
    thinking: "disabled",
    timeoutMs: 240_000,
  });
  const manager = new RunManager({
    repo,
    engine: () => createTeamPipeline(model),
    dailyTokenBudget: cfg.dailyTokenBudget,
    maxConcurrentModelCalls: cfg.maxConcurrentRuns,
  });
  manager.recoverInterrupted();
  g.__openlineDb = db;
  g.__openlineManager = manager;
  return manager;
}
