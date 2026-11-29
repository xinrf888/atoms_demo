// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- 测试里要直接操作 jsdom 窗口和伪 iframe 上的任意属性 */
// @ts-expect-error jsdom 没有自带类型声明，仓库也不装 @types/jsdom
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppSandbox, { embedRuntime } from "@/components/sandbox/AppSandbox";
import { LIMITS } from "../config";
import type { Check, CheckResult, StorageOp } from "../types";
import { SandboxController, applyStorageOp } from "./controller";

const DOC = "<!doctype html><html><body>hi</body></html>";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length) cleanups.pop()!();
});

/** 假的沙箱 iframe：contentWindow 是另一个真实的 jsdom 窗口，这样 MessageEvent 的 source 能对上 */
function fakeIframe() {
  const frameWin = new JSDOM("<!doctype html><html></html>").window as unknown as Window;
  cleanups.push(() => (frameWin as any).close());
  const postMessage = vi.fn();
  (frameWin as any).postMessage = postMessage;
  const iframe = {
    contentWindow: frameWin,
    srcdoc: "",
    getAttribute(name: string) {
      return name === "srcdoc" && this.srcdoc ? this.srcdoc : null;
    },
    removeAttribute: vi.fn(function (this: any, name: string) {
      if (name === "srcdoc") this.srcdoc = "";
    }),
  };
  return { iframe: iframe as unknown as HTMLIFrameElement, frameWin, postMessage, iframeRaw: iframe };
}

function check(id: string, partial: Partial<Check> = {}): Check {
  return { id, title: `检查 ${id}`, hooks: [], steps: [], expect: [], ...partial };
}

function emit(frameWin: Window, data: unknown, source: Window | null = frameWin) {
  window.dispatchEvent(new MessageEvent("message", { source: source as Window, data }));
}

function resultOf(id: string, status: CheckResult["status"], extra: Partial<CheckResult> = {}): CheckResult {
  return { id, title: `检查 ${id}`, status, durationMs: 1, ...extra };
}

const flush = () => (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise<void>((r) => setTimeout(r, 0)));

async function loadedController(extra: { onError?: (m: string) => void; onStorage?: (op: any) => void } = {}) {
  const f = fakeIframe();
  const c = new SandboxController(f.iframe, { onStorage: extra.onStorage ?? vi.fn(), onError: extra.onError ?? vi.fn() });
  const p = c.load(DOC);
  emit(f.frameWin, { source: "openline", type: "rt.ready" });
  await p;
  return { ...f, c };
}

describe("applyStorageOp", () => {
  it("set 写入并返回新对象", () => {
    const data = { a: "1" };
    const next = applyStorageOp(data, { op: "set", key: "b", value: "2" });
    expect(next).toEqual({ a: "1", b: "2" });
    expect(next).not.toBe(data);
    expect(data).toEqual({ a: "1" });
  });

  it("remove 删除指定键；键不存在时不变", () => {
    expect(applyStorageOp({ a: "1", b: "2" }, { op: "remove", key: "a", value: null })).toEqual({ b: "2" });
    expect(applyStorageOp({ a: "1" }, { op: "remove", key: "zz", value: null })).toEqual({ a: "1" });
  });

  it("clear 清空", () => {
    expect(applyStorageOp({ a: "1", b: "2" }, { op: "clear", key: null, value: null })).toEqual({});
  });

  it("不合法的操作原样返回；__proto__ 这样的键不会污染原型", () => {
    expect(applyStorageOp({ a: "1" }, { op: "set", key: null, value: "x" })).toEqual({ a: "1" });
    expect(applyStorageOp({ a: "1" }, { op: "nope", key: "a", value: "x" } as unknown as StorageOp)).toEqual({ a: "1" });
    const next = applyStorageOp({}, { op: "set", key: "__proto__", value: "x" });
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(next, "__proto__")).toBe(true);
    expect(next.__proto__).toBe("x");
  });
});

describe("SandboxController.load", () => {
  it("用 srcdoc 装入文档并等 rt.ready", async () => {
    const f = fakeIframe();
    const c = new SandboxController(f.iframe, { onStorage: vi.fn(), onError: vi.fn() });
    let loaded = false;
    const p = c.load(DOC).then(() => {
      loaded = true;
    });
    expect(f.iframeRaw.srcdoc).toBe(DOC);
    await flush();
    expect(loaded).toBe(false);
    emit(f.frameWin, { source: "openline", type: "rt.ready" });
    await p;
    expect(loaded).toBe(true);
  });

  it("同一份文档再次 load 时强制重载", async () => {
    const f = fakeIframe();
    const c = new SandboxController(f.iframe, { onStorage: vi.fn(), onError: vi.fn() });
    const p1 = c.load(DOC);
    emit(f.frameWin, { source: "openline", type: "rt.ready" });
    await p1;
    const p2 = c.load(DOC);
    expect(f.iframeRaw.removeAttribute).toHaveBeenCalledWith("srcdoc");
    // 同一个任务里摘了又设回，浏览器不会重新加载，所以到下一个任务才装回
    expect(f.iframeRaw.srcdoc).toBe("");
    await new Promise((r) => setTimeout(r, 5));
    expect(f.iframeRaw.srcdoc).toBe(DOC);
    emit(f.frameWin, { source: "openline", type: "rt.ready" });
    await expect(p2).resolves.toBeUndefined();
  });

  it("只接受来自这个 iframe 窗口、且 source 为 openline 的消息", async () => {
    const f = fakeIframe();
    const c = new SandboxController(f.iframe, { onStorage: vi.fn(), onError: vi.fn() });
    let loaded = false;
    const p = c.load(DOC).then(() => {
      loaded = true;
    });
    const stranger = new JSDOM("<!doctype html><html></html>").window as unknown as Window;
    cleanups.push(() => (stranger as any).close());
    emit(stranger, { source: "openline", type: "rt.ready" }, stranger);
    emit(f.frameWin, { source: "someone-else", type: "rt.ready" });
    emit(f.frameWin, "rt.ready");
    await flush();
    expect(loaded).toBe(false);
    emit(f.frameWin, { source: "openline", type: "rt.ready" });
    await p;
  });

  it("一直等不到 rt.ready 就超时拒绝", async () => {
    vi.useFakeTimers();
    const f = fakeIframe();
    const c = new SandboxController(f.iframe, { onStorage: vi.fn(), onError: vi.fn() });
    const p = c.load(DOC);
    const expectation = expect(p).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(15_001);
    await expectation;
  });
});

describe("SandboxController 的消息分发", () => {
  it("storage.op 转给 onStorage，runtime.error 转给 onError", async () => {
    const onStorage = vi.fn();
    const onError = vi.fn();
    const f = fakeIframe();
    new SandboxController(f.iframe, { onStorage, onError });
    emit(f.frameWin, { source: "openline", type: "storage.op", op: "set", key: "a", value: "1" });
    emit(f.frameWin, { source: "openline", type: "storage.op", op: "bogus", key: "a", value: "1" });
    emit(f.frameWin, { source: "openline", type: "runtime.error", message: "出错了" });
    emit(f.frameWin, { source: "openline", type: "runtime.error" });
    expect(onStorage).toHaveBeenCalledTimes(1);
    expect(onStorage).toHaveBeenCalledWith({ op: "set", key: "a", value: "1" });
    expect(onError.mock.calls).toEqual([["出错了"], [""]]);
  });

  it("destroy 之后不再处理消息", () => {
    const onError = vi.fn();
    const f = fakeIframe();
    const c = new SandboxController(f.iframe, { onStorage: vi.fn(), onError });
    c.destroy();
    emit(f.frameWin, { source: "openline", type: "runtime.error", message: "出错了" });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("SandboxController.runPlan", () => {
  it("逐条执行：发 test.run，收 test.result，title 用检查自己的", async () => {
    const { frameWin, postMessage, c } = await loadedController();
    const progress: Array<[string, string]> = [];
    const p = c.runPlan([check("c1", { title: "能添加任务" })], (id, s) => progress.push([id, s]));
    await flush();
    expect(postMessage).toHaveBeenCalledWith({ source: "openline", type: "test.run", check: check("c1", { title: "能添加任务" }) }, "*");
    emit(frameWin, { source: "openline", type: "test.result", result: { id: "c1", title: "运行时乱写的", status: "passed", durationMs: 3 } });
    const report = await p;
    expect(report).toEqual({
      checks: [{ id: "c1", title: "能添加任务", status: "passed", durationMs: 3 }],
      runtimeErrors: [],
      passed: 1,
      total: 1,
    });
    expect(progress).toEqual([["c1", "running"], ["c1", "passed"]]);
  });

  it("某条检查 15 秒没结果记为 error，然后继续往下执行", async () => {
    vi.useFakeTimers();
    const { frameWin, postMessage, c } = await loadedController();
    const progress: Array<[string, string]> = [];
    const p = c.runPlan([check("c1"), check("c2")], (id, s) => progress.push([id, s]));
    await flush();
    expect(postMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    // c1 超时后 c2 已经在跑
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[1][0].check.id).toBe("c2");
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c2", "passed") });
    const report = await p;
    expect(report.checks.map((r) => [r.id, r.status, r.title])).toEqual([
      ["c1", "error", "检查 c1"],
      ["c2", "passed", "检查 c2"],
    ]);
    expect(report.checks[0].failure?.message).toContain("超时");
    expect(report.passed).toBe(1);
    expect(report.total).toBe(2);
    expect(progress).toEqual([
      ["c1", "running"],
      ["c1", "error"],
      ["c2", "running"],
      ["c2", "passed"],
    ]);
  });

  it("过了 testRunTimeoutMs 之后，剩下的检查记为 failed：超时未执行", async () => {
    vi.useFakeTimers();
    const { frameWin, c } = await loadedController();
    const progress: Array<[string, string]> = [];
    const plan = ["c1", "c2", "c3", "c4", "c5"].map((id) => check(id));
    const p = c.runPlan(plan, (id, s) => progress.push([id, s]));
    await flush();
    // 每条都卡满 15 秒：c1–c4 各自 error，到 c5 时整份计划已超过上限
    await vi.advanceTimersByTimeAsync(LIMITS.testRunTimeoutMs + 1);
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c5", "passed") });
    const report = await p;
    expect(report.checks.map((r) => r.status)).toEqual(["error", "error", "error", "error", "failed"]);
    expect(report.checks[4].failure).toMatchObject({ kind: "runtime", message: "超时未执行" });
    expect(report.passed).toBe(0);
    expect(report.total).toBe(5);
    expect(progress.at(-1)).toEqual(["c5", "failed"]);
  });

  it("执行期间的 runtime.error 记进报告并归属到正在执行的检查；没有在执行的检查时为 null", async () => {
    const onError = vi.fn();
    const { frameWin, c } = await loadedController({ onError });
    const p = c.runPlan([check("c1", { fresh: true }), check("c2")], () => {});
    await flush();
    // c1 的 fresh 重载期间：还没有检查在执行
    emit(frameWin, { source: "openline", type: "runtime.error", message: "加载时的错误" });
    emit(frameWin, { source: "openline", type: "rt.ready" });
    await flush();
    emit(frameWin, { source: "openline", type: "runtime.error", message: "第一条的错" });
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c1", "passed") });
    await flush();
    emit(frameWin, { source: "openline", type: "runtime.error", message: "第二条的错" });
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c2", "failed") });
    const report = await p;
    expect(report.runtimeErrors).toEqual([
      { message: "加载时的错误", checkId: null },
      { message: "第一条的错", checkId: "c1" },
      { message: "第二条的错", checkId: "c2" },
    ]);
    expect(onError.mock.calls).toEqual([["加载时的错误"], ["第一条的错"], ["第二条的错"]]);
    expect(report.checks.map((r) => r.status)).toEqual(["passed", "failed"]);
  });

  it("带 fresh 的检查先重载文档并等 rt.ready，再发 test.run", async () => {
    const { frameWin, postMessage, c, iframeRaw } = await loadedController();
    const p = c.runPlan([check("c1", { fresh: true })], () => {});
    await flush();
    expect(iframeRaw.removeAttribute).toHaveBeenCalledWith("srcdoc");
    expect(iframeRaw.srcdoc).toBe(DOC);
    expect(postMessage).not.toHaveBeenCalled();
    emit(frameWin, { source: "openline", type: "rt.ready" });
    await flush();
    expect(postMessage).toHaveBeenCalledTimes(1);
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c1", "passed") });
    expect((await p).checks[0].status).toBe("passed");
  });

  it("fresh 重载失败时该条记为 error，继续下一条", async () => {
    vi.useFakeTimers();
    const { frameWin, postMessage, c } = await loadedController();
    const p = c.runPlan([check("c1", { fresh: true }), check("c2")], () => {});
    await flush();
    await vi.advanceTimersByTimeAsync(15_001); // c1 重载一直等不到 rt.ready
    emit(frameWin, { source: "openline", type: "rt.ready" }); // 这是 c2 之前（没有 fresh）不会被用到
    await flush();
    emit(frameWin, { source: "openline", type: "test.result", result: resultOf("c2", "passed") });
    const report = await p;
    expect(report.checks.map((r) => [r.id, r.status])).toEqual([
      ["c1", "error"],
      ["c2", "passed"],
    ]);
    expect(report.checks[0].failure?.message).toContain("重载");
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("运行时回传的状态不合法时按 error 处理", async () => {
    const { frameWin, c } = await loadedController();
    const p = c.runPlan([check("c1")], () => {});
    await flush();
    emit(frameWin, { source: "openline", type: "test.result", result: { id: "c1", status: "yolo" } });
    const report = await p;
    expect(report.checks[0].status).toBe("error");
  });

  it("destroy 会结束正在等待的检查", async () => {
    const { c } = await loadedController();
    const p = c.runPlan([check("c1"), check("c2")], () => {});
    await flush();
    c.destroy();
    const report = await p;
    expect(report.checks.map((r) => r.status)).toEqual(["error", "error"]);
  });
});

describe("AppSandbox", () => {
  it("embedRuntime：没有运行时就插到 head 最前面；已有运行时或没有 head 也能处理", () => {
    const withHead = embedRuntime('<!doctype html><html><head><title>t</title></head><body><script>app()</script></body></html>', {
      a: "1",
    });
    expect(withHead.startsWith('<!doctype html><html><head><script>window.__OPENLINE_SEED__={"a":"1"};')).toBe(true);
    expect(withHead.indexOf("window.__OPENLINE_SEED__")).toBeLessThan(withHead.indexOf("<script>app()</script>"));
    expect(embedRuntime("<p>fragment</p>", {})).toMatch(/^<script>window\.__OPENLINE_SEED__=\{\};<\/script>/);
    expect(embedRuntime(withHead, { b: "2" })).toBe(withHead); // 已经带运行时的原样返回
  });

  it("渲染 sandbox=allow-scripts 的 iframe，挂载时创建控制器并用 srcdoc 装入文档；文档变化时重新加载", async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      host.remove();
    });
    const ref: { current: SandboxController | null } = { current: null };
    const onError = vi.fn();
    const props = {
      seed: { a: "1" },
      onStorageOp: vi.fn(),
      onError,
      controllerRef: ref,
      frameWidth: "mobile" as const,
    };
    await act(async () => {
      root.render(createElement(AppSandbox, { ...props, document: "<!doctype html><html><head></head><body><p>x</p></body></html>" }));
    });
    const iframe = host.querySelector("iframe")!;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.className).toContain("w-[390px]");
    expect(ref.current).toBeInstanceOf(SandboxController);
    const srcdoc = iframe.getAttribute("srcdoc")!;
    expect(srcdoc.startsWith("<!doctype html><html><head><script>window.__OPENLINE_SEED__=")).toBe(true);
    expect(srcdoc).toContain("<p>x</p>");

    // 同样的 props 再渲染一次不会重装
    await act(async () => {
      root.render(createElement(AppSandbox, { ...props, document: "<!doctype html><html><head></head><body><p>x</p></body></html>" }));
    });
    expect(iframe.getAttribute("srcdoc")).toBe(srcdoc);

    await act(async () => {
      root.render(createElement(AppSandbox, { ...props, frameWidth: "full", document: "<!doctype html><html><head></head><body><p>y</p></body></html>" }));
    });
    expect(iframe.getAttribute("srcdoc")).toContain("<p>y</p>");
    expect(iframe.className).not.toContain("w-[390px]");

    await act(async () => {
      root.unmount();
    });
    expect(ref.current).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("load 对同一份文档的重载", () => {
  it("先摘掉 srcdoc，到下一个任务再装回去（同一个任务里摘了又设回，浏览器不会重新加载）", async () => {
    const doc = "<!doctype html><html><body><p>x</p></body></html>";
    const iframe = document.createElement("iframe");
    iframe.srcdoc = doc;
    const c = new SandboxController(iframe, { onStorage: vi.fn(), onError: vi.fn() });
    const p = c.load(doc);
    expect(iframe.getAttribute("srcdoc")).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    expect(iframe.getAttribute("srcdoc")).toBe(doc);
    c.destroy();
    await expect(p).rejects.toMatchObject({ name: "SandboxLoadAborted" });
  });

  it("装不同的文档时立刻设置；重载还没装回就被新的加载取代时，不再装回旧文档", async () => {
    const iframe = document.createElement("iframe");
    iframe.srcdoc = "<p>a</p>";
    const c = new SandboxController(iframe, { onStorage: vi.fn(), onError: vi.fn() });
    const first = c.load("<p>a</p>").catch((e: Error) => e.name);
    const second = c.load("<p>b</p>").catch((e: Error) => e.name);
    expect(iframe.getAttribute("srcdoc")).toBe("<p>b</p>");
    await new Promise((r) => setTimeout(r, 5));
    expect(iframe.getAttribute("srcdoc")).toBe("<p>b</p>");
    c.destroy();
    expect(await first).toBe("SandboxLoadAborted");
    expect(await second).toBe("SandboxLoadAborted");
  });
});
