/**
 * 父页面这一侧的沙箱控制器（docs/architecture.md 5.3、5.4）。
 *
 * 职责：用 srcdoc 把文档装进沙箱 iframe、等运行时就绪、逐条下发检查、收集结果，
 * 并把沙箱里的存储写入和运行时错误转交给调用方。
 *
 * 信任边界：只接受来自自己创建的 iframe 窗口、且 source 为 "openline" 的消息。
 */
import { LIMITS } from "../config";
import type { Check, CheckFailure, CheckResult, StorageOp, TestReport } from "../types";

/** 等待 rt.ready 的上限 */
export const LOAD_TIMEOUT_MS = 15_000;
/** 单条检查等结果的上限 */
export const CHECK_TIMEOUT_MS = 15_000;
/** load() 因为被新的加载取代、或控制器被销毁而中止时，错误的 name 是这个；调用方一般可以忽略 */
export const LOAD_ABORTED = "SandboxLoadAborted";

const SOURCE = "openline";

function abortedError(message: string): Error {
  const err = new Error(message);
  err.name = LOAD_ABORTED;
  return err;
}

export interface ControllerOptions {
  onStorage: (op: StorageOp) => void;
  onError: (message: string) => void;
}

export type CheckProgress = (id: string, status: "running" | "passed" | "failed" | "error") => void;

type RuntimeMessage =
  | { source: "openline"; type: "rt.ready" }
  | ({ source: "openline"; type: "storage.op" } & StorageOp)
  | { source: "openline"; type: "runtime.error"; message: string }
  | { source: "openline"; type: "test.result"; result: CheckResult };

/**
 * 把一次存储写入应用到数据上，返回新对象；不合法的操作原样返回。
 * 写入用 defineProperty，"__proto__" 这样的键不会污染原型。
 */
export function applyStorageOp(data: Record<string, string>, op: StorageOp): Record<string, string> {
  const next: Record<string, string> = { ...data };
  if (!op || typeof op !== "object") return next;
  if (op.op === "clear") return {};
  if (op.key === null || op.key === undefined) return next;
  if (op.op === "set") {
    Object.defineProperty(next, op.key, { value: op.value ?? "", writable: true, enumerable: true, configurable: true });
  } else if (op.op === "remove") {
    delete next[op.key];
  }
  return next;
}

function runtimeFailure(message: string): CheckFailure {
  return { step: "runtime", kind: "runtime", target: "", expected: "", actual: "", message };
}

function synthesized(check: Check, status: CheckResult["status"], message: string): CheckResult {
  return { id: check.id, title: check.title, status, failure: runtimeFailure(message), durationMs: 0 };
}

/** 以检查自己的 id/title 为准，并校验运行时回传的状态 */
function normalizeResult(check: Check, raw: unknown): CheckResult {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<CheckResult>;
  const durationMs = Number(r.durationMs) || 0;
  if (r.status === "passed" || r.status === "failed" || r.status === "error") {
    return { id: check.id, title: check.title, status: r.status, failure: r.failure, durationMs };
  }
  return { ...synthesized(check, "error", "运行时回传的结果不合法"), durationMs };
}

interface PendingRun {
  check: Check;
  resolve: (result: CheckResult) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class SandboxController {
  private iframe: HTMLIFrameElement;
  private opts: ControllerOptions;
  /** 最近一次装入的文档；fresh 重载时用它 */
  private document: string | null = null;

  private loadResolve: (() => void) | null = null;
  private loadReject: ((err: Error) => void) | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;

  private pending: PendingRun | null = null;
  /** 当前 test.run 已发出、结果未回的检查；此时收到的 runtime.error 归属到它 */
  private currentCheckId: string | null = null;
  /** 当前这次 runPlan 收集的运行时错误；不在执行计划时为 null */
  private runtimeErrors: { message: string; checkId: string | null }[] | null = null;
  private destroyed = false;

  constructor(iframe: HTMLIFrameElement, opts: ControllerOptions) {
    this.iframe = iframe;
    this.opts = opts;
    if (typeof window !== "undefined") window.addEventListener("message", this.onMessage);
  }

  /** 把文档装进沙箱，等运行时发来 rt.ready */
  load(document: string): Promise<void> {
    this.document = document;
    this.settlePending("文档重新加载，检查中止");
    this.loadReject?.(abortedError("被新的加载取代"));
    return new Promise<void>((resolve, reject) => {
      this.clearLoad();
      this.loadResolve = resolve;
      this.loadReject = reject;
      this.loadTimer = setTimeout(() => {
        this.clearLoad();
        reject(new Error(`沙箱加载超时：${LOAD_TIMEOUT_MS} 毫秒内没有就绪`));
      }, LOAD_TIMEOUT_MS);
      if (this.iframe.getAttribute("srcdoc") === document) {
        // 同一份文档再装一次（fresh 重载）：先摘掉属性，保证浏览器真的重新加载。
        // 要到下一个任务再装回去：同一个任务里摘了又设回，浏览器不会重新加载。
        // 装回之前如果被新的加载取代了，就不再装回旧文档。
        this.iframe.removeAttribute("srcdoc");
        setTimeout(() => {
          if (this.loadResolve === resolve) this.iframe.srcdoc = document;
        }, 0);
      } else {
        this.iframe.srcdoc = document;
      }
    });
  }

  /** 逐条执行检查。带 fresh 的先重载；每条超时记 error；整份计划超时后剩余的记 failed */
  async runPlan(checks: Check[], onProgress: CheckProgress): Promise<TestReport> {
    const startedAt = Date.now();
    const runtimeErrors: { message: string; checkId: string | null }[] = [];
    this.runtimeErrors = runtimeErrors;
    const results: CheckResult[] = [];
    const overBudget = () => Date.now() - startedAt >= LIMITS.testRunTimeoutMs;

    try {
      for (const check of checks) {
        if (this.destroyed) {
          results.push(synthesized(check, "error", "沙箱控制器已销毁"));
          onProgress(check.id, "error");
          continue;
        }
        if (overBudget()) {
          results.push(synthesized(check, "failed", "超时未执行"));
          onProgress(check.id, "failed");
          continue;
        }

        if (check.fresh) {
          try {
            await this.load(this.document ?? "");
          } catch (err) {
            results.push(synthesized(check, "error", `重载文档失败：${err instanceof Error ? err.message : String(err)}`));
            onProgress(check.id, "error");
            continue;
          }
          if (overBudget()) {
            results.push(synthesized(check, "failed", "超时未执行"));
            onProgress(check.id, "failed");
            continue;
          }
        }

        onProgress(check.id, "running");
        const result = await this.runOne(check);
        results.push(result);
        onProgress(check.id, result.status);
      }
    } finally {
      this.runtimeErrors = null;
    }
    return {
      checks: results,
      runtimeErrors,
      passed: results.filter((r) => r.status === "passed").length,
      total: checks.length,
    };
  }

  /** 摘掉监听、清掉计时器；之后不再处理任何消息 */
  destroy(): void {
    this.destroyed = true;
    const reject = this.loadReject;
    this.clearLoad();
    reject?.(abortedError("沙箱控制器已销毁"));
    this.settlePending("沙箱控制器已销毁");
    this.runtimeErrors = null;
    if (typeof window !== "undefined") window.removeEventListener("message", this.onMessage);
  }

  // ---------- 内部 ----------

  private runOne(check: Check): Promise<CheckResult> {
    return new Promise<CheckResult>((resolve) => {
      const pending: PendingRun = { check, resolve, timer: null };
      pending.timer = setTimeout(() => {
        if (this.pending !== pending) return;
        this.finishPending(pending, synthesized(check, "error", `检查超时：等待 ${CHECK_TIMEOUT_MS} 毫秒仍没有结果`));
      }, CHECK_TIMEOUT_MS);
      this.pending = pending;
      this.currentCheckId = check.id;
      this.post({ source: SOURCE, type: "test.run", check });
    });
  }

  private finishPending(pending: PendingRun, result: CheckResult): void {
    if (pending.timer) clearTimeout(pending.timer);
    if (this.pending === pending) {
      this.pending = null;
      this.currentCheckId = null;
    }
    pending.resolve(result);
  }

  private settlePending(message: string): void {
    if (this.pending) this.finishPending(this.pending, synthesized(this.pending.check, "error", message));
  }

  private clearLoad(): void {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    this.loadResolve = null;
    this.loadReject = null;
  }

  private post(message: object): void {
    const target = this.iframe.contentWindow;
    if (!target) return;
    target.postMessage(message, "*");
  }

  private onMessage = (event: MessageEvent): void => {
    if (this.destroyed) return;
    if (!this.iframe.contentWindow || event.source !== this.iframe.contentWindow) return;
    const data = event.data as RuntimeMessage | null;
    if (!data || typeof data !== "object" || data.source !== SOURCE) return;

    switch (data.type) {
      case "rt.ready": {
        const resolve = this.loadResolve;
        this.clearLoad();
        resolve?.();
        return;
      }
      case "storage.op": {
        if (data.op !== "set" && data.op !== "remove" && data.op !== "clear") return;
        this.opts.onStorage({ op: data.op, key: data.key ?? null, value: data.value ?? null });
        return;
      }
      case "runtime.error": {
        const message = typeof data.message === "string" ? data.message : "";
        if (this.runtimeErrors) this.runtimeErrors.push({ message, checkId: this.currentCheckId });
        this.opts.onError(message);
        return;
      }
      case "test.result": {
        if (!this.pending) return;
        const raw = data.result as { id?: unknown } | null;
        if (!raw || typeof raw !== "object" || raw.id !== this.pending.check.id) return;
        this.finishPending(this.pending, normalizeResult(this.pending.check, raw));
        return;
      }
      default:
    }
  };
}
