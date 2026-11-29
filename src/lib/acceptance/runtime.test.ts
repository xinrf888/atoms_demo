// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- 测试里要直接操作 jsdom 窗口上的任意属性 */
// @ts-expect-error jsdom 没有自带类型声明，仓库也不装 @types/jsdom
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import type { Check, CheckResult } from "../types";
import { SANDBOX_RUNTIME_JS, runtimeScriptTag } from "./runtime";

/**
 * 测试里通过全局配置对象把等待时间调短；生产默认值（50 / 3000 / 2000 / 250）保持不变。
 */
const FAST = { pollMs: 5, elementTimeoutMs: 150, assertTimeoutMs: 150, stepPauseMs: 5 };

interface Booted {
  win: any;
  doc: Document;
  posted: any[];
  run: (check: Check) => Promise<CheckResult>;
  message: (data: unknown) => void;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** 在一个干净的 jsdom 窗口里启动运行时，收集它发给父页面的消息 */
function boot(
  html = "",
  seed: Record<string, string> = {},
  config: Record<string, number> = {},
  beforeEval?: (win: any) => void,
): Booted {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, {
    runScripts: "outside-only",
  });
  const win = dom.window as any;
  cleanups.push(() => win.close());
  win.__OPENLINE_SEED__ = seed;
  win.__OPENLINE_RUNTIME_CONFIG__ = { ...FAST, ...config };
  const posted: any[] = [];
  win.parent.postMessage = (msg: any) => {
    posted.push(msg);
  };
  beforeEval?.(win);
  win.eval(SANDBOX_RUNTIME_JS);
  return {
    win,
    doc: win.document as Document,
    posted,
    run: (check) => win.__OPENLINE_RUNTIME__.runCheck(check) as Promise<CheckResult>,
    message: (data) => win.dispatchEvent(new win.MessageEvent("message", { data })),
  };
}

function check(partial: Partial<Check> = {}): Check {
  return { id: "c1", title: "示例检查", hooks: [], steps: [], expect: [], ...partial };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitResult(posted: any[], id: string, timeout = 3000): Promise<CheckResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const msg = posted.find((m) => m && m.type === "test.result" && m.result && m.result.id === id);
      if (msg) return resolve(msg.result as CheckResult);
      if (Date.now() - started > timeout) return reject(new Error(`没有收到 ${id} 的 test.result：${JSON.stringify(posted)}`));
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe("存储垫片", () => {
  it("读、写、删、清空 localStorage，并通过 storage.op 通知父页面", () => {
    const { win, posted } = boot("", { a: "1" });
    const ls = win.localStorage;
    expect(ls.getItem("a")).toBe("1");
    expect(ls.getItem("zzz")).toBeNull();
    expect(ls.length).toBe(1);
    expect(ls.key(0)).toBe("a");
    expect(ls.key(1)).toBeNull();

    ls.setItem("b", "2");
    expect(ls.getItem("b")).toBe("2");
    expect(ls.length).toBe(2);
    expect(ls.key(1)).toBe("b");
    expect(posted).toContainEqual({ source: "openline", type: "storage.op", op: "set", key: "b", value: "2" });

    ls.removeItem("a");
    expect(ls.getItem("a")).toBeNull();
    expect(posted).toContainEqual({ source: "openline", type: "storage.op", op: "remove", key: "a", value: null });

    ls.clear();
    expect(ls.length).toBe(0);
    expect(ls.key(0)).toBeNull();
    expect(posted).toContainEqual({ source: "openline", type: "storage.op", op: "clear", key: null, value: null });

    // 删除不存在的键、清空空存储：没有变化，不发消息
    const before = posted.length;
    ls.removeItem("nope");
    ls.clear();
    expect(posted.length).toBe(before);
  });

  it("sessionStorage 仅内存，不通知父页面", () => {
    const { win, posted } = boot("", { a: "1" });
    const ss = win.sessionStorage;
    expect(ss.getItem("a")).toBeNull();
    ss.setItem("x", "y");
    expect(ss.getItem("x")).toBe("y");
    ss.removeItem("x");
    ss.clear();
    expect(posted.filter((m) => m.type === "storage.op")).toEqual([]);
    // 两个存储互不影响
    expect(win.localStorage.getItem("a")).toBe("1");
    expect(win.localStorage.getItem("x")).toBeNull();
  });

  it("文档加载完成后发 rt.ready", () => {
    const { posted } = boot();
    expect(posted).toContainEqual({ source: "openline", type: "rt.ready" });
  });

  it("键和值会被转成字符串", () => {
    const { win } = boot();
    win.localStorage.setItem(1, 2);
    expect(win.localStorage.getItem("1")).toBe("2");
  });
});

describe("runtimeScriptTag", () => {
  it("先注入初始数据再注入运行时，两段都不会被 </script 提前结束", async () => {
    const evil = "</script><script>window.__x=1</script>";
    const tag = runtimeScriptTag({ evil, 中文名: "值" });
    expect(tag.match(/<script>/g)).toHaveLength(2);
    expect(tag.match(/<\/script>/g)).toHaveLength(2);
    expect(tag.startsWith("<script>window.__OPENLINE_SEED__=")).toBe(true);
    expect(tag).not.toContain("</script><script>window.__x");

    const posted: any[] = [];
    const dom = new JSDOM(`<!doctype html><html><head>${tag}</head><body></body></html>`, {
      runScripts: "dangerously",
      beforeParse(w: any) {
        (w as any).parent.postMessage = (msg: any) => {
          posted.push(msg);
        };
      },
    });
    const win = dom.window as any;
    cleanups.push(() => win.close());
    expect(win.__x).toBeUndefined();
    expect(win.localStorage.getItem("evil")).toBe(evil);
    expect(win.localStorage.getItem("中文名")).toBe("值");
    await sleep(30); // DOMContentLoaded 在解析完成后才触发
    expect(posted).toContainEqual({ source: "openline", type: "rt.ready" });
  });

  it("运行时代码本身不含会打断 script 的序列，也没有 import 和模板字符串依赖", () => {
    expect(SANDBOX_RUNTIME_JS).not.toContain("</script");
    expect(SANDBOX_RUNTIME_JS).not.toContain("<!--");
    expect(/^\s*(import\s|export\s)/m.test(SANDBOX_RUNTIME_JS)).toBe(false);
  });
});

describe("补齐缺失接口", () => {
  it("crypto.randomUUID 不存在时补上，返回 v4 格式且每次不同", () => {
    const { win } = boot("", {}, {}, (w) => {
      Object.defineProperty(w, "crypto", {
        configurable: true,
        value: {
          getRandomValues: (a: Uint8Array) => {
            for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
            return a;
          },
        },
      });
    });
    const uuid = win.crypto.randomUUID();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(win.crypto.randomUUID()).not.toBe(uuid);
  });

  it("连 getRandomValues 都没有时也能生成", () => {
    const { win } = boot("", {}, {}, (w) => {
      Object.defineProperty(w, "crypto", { configurable: true, value: {} });
    });
    expect(win.crypto.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("错误捕获", () => {
  it("console.error、window error 事件、unhandledrejection 都转发为 runtime.error", () => {
    const { win, posted } = boot();
    win.console.error("保存失败", new Error("磁盘满"));
    expect(posted).toContainEqual({ source: "openline", type: "runtime.error", message: expect.stringContaining("保存失败") });
    expect(posted.at(-1).message).toContain("磁盘满");

    win.dispatchEvent(new win.ErrorEvent("error", { message: "同步异常", error: new RangeError("同步异常") }));
    expect(posted).toContainEqual({ source: "openline", type: "runtime.error", message: "同步异常" });

    const ev = new win.Event("unhandledrejection");
    Object.defineProperty(ev, "reason", { value: new Error("异步异常") });
    win.dispatchEvent(ev);
    expect(posted).toContainEqual({ source: "openline", type: "runtime.error", message: "异步异常" });
  });

  it("第二次启动运行时是空操作，不会重复安装", () => {
    const { win, posted } = boot();
    win.eval(SANDBOX_RUNTIME_JS);
    win.console.error("只会报一次");
    expect(posted.filter((m) => m.type === "runtime.error")).toHaveLength(1);
    expect(posted.filter((m) => m.type === "rt.ready")).toHaveLength(1);
  });
});

describe("动作", () => {
  it("click 找不到元素时自动等待，元素出现后通过", async () => {
    const b = boot("", {}, { elementTimeoutMs: 400 });
    setTimeout(() => {
      const btn = b.doc.createElement("button");
      btn.setAttribute("data-test", "add");
      btn.id = "late";
      b.doc.body.appendChild(btn);
    }, 80);
    const r = await b.run(check({ steps: [{ action: "click", target: "[data-test=add]" }], expect: [{ assert: "visible", target: "#late" }] }));
    expect(r.status).toBe("passed");
    expect(r.failure).toBeUndefined();
  });

  it("click 超时后失败，失败信息指出目标", async () => {
    const b = boot("", {}, { elementTimeoutMs: 60 });
    const r = await b.run(check({ steps: [{ action: "click", target: "[data-test=nope]" }] }));
    expect(r.status).toBe("failed");
    expect(r.failure).toMatchObject({ kind: "action", target: "[data-test=nope]", step: expect.stringContaining("click") });
    expect(r.failure!.message).toContain("等待");
  });

  it("元素存在但不可见时视为没找到", async () => {
    const b = boot(`<button data-test="add" style="display:none"></button>`, {}, { elementTimeoutMs: 60 });
    const r = await b.run(check({ steps: [{ action: "click", target: "[data-test=add]" }] }));
    expect(r.status).toBe("failed");
    expect(r.failure?.kind).toBe("action");
  });

  it("text=添加 能定位到按钮，并优先用它最近的 button", async () => {
    const b = boot(`<section><h2>添加任务</h2><button type="button"><span>添加</span></button><button>删除</button></section>`);
    const clicked: Element[] = [];
    b.doc.querySelectorAll("button").forEach((el) => el.addEventListener("click", (e) => clicked.push(e.currentTarget as Element)));
    const r = await b.run(check({ steps: [{ action: "click", target: "text=添加" }, { action: "click", target: "text=删除" }] }));
    expect(r.status).toBe("passed");
    const buttons = b.doc.querySelectorAll("button");
    expect(clicked).toEqual([buttons[0], buttons[1]]);
  });

  it("type 聚焦、设值并触发 input 和 change", async () => {
    const b = boot(`<input data-test="input">`);
    const input = b.doc.querySelector("input")!;
    const events: string[] = [];
    for (const t of ["focus", "input", "change"]) input.addEventListener(t, () => events.push(t));
    const r = await b.run(
      check({
        steps: [{ action: "type", target: "[data-test=input]", value: "买牛奶" }],
        expect: [{ assert: "value", target: "[data-test=input]", value: "牛奶" }],
      }),
    );
    expect(r.status).toBe("passed");
    expect((input as HTMLInputElement).value).toBe("买牛奶");
    expect(events.indexOf("input")).toBeGreaterThan(-1);
    expect(events.indexOf("input")).toBeLessThan(events.indexOf("change"));
  });

  it("press 派发 keydown、keypress、keyup", async () => {
    const b = boot(`<input data-test="input">`);
    const input = b.doc.querySelector("input")!;
    const seen: string[] = [];
    for (const t of ["keydown", "keypress", "keyup"]) input.addEventListener(t, (e) => seen.push(`${t}:${(e as KeyboardEvent).key}`));
    const r = await b.run(check({ steps: [{ action: "press", target: "[data-test=input]", value: "Enter" }] }));
    expect(r.status).toBe("passed");
    expect(seen).toEqual(["keydown:Enter", "keypress:Enter", "keyup:Enter"]);
  });

  it("wait 会停顿指定毫秒", async () => {
    const b = boot();
    const started = Date.now();
    const r = await b.run(check({ steps: [{ action: "wait", value: 60 }] }));
    expect(r.status).toBe("passed");
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });
});

describe("断言", () => {
  it("count 断言支持 \"1\" 与 \">=1\"", async () => {
    const two = boot(`<ul><li data-test="item">a</li><li data-test="item">b</li></ul>`);
    expect((await two.run(check({ expect: [{ assert: "count", target: "[data-test=item]", value: ">=1" }] }))).status).toBe("passed");
    const exact = await two.run(check({ expect: [{ assert: "count", target: "[data-test=item]", value: "1" }] }));
    expect(exact.status).toBe("failed");
    expect(exact.failure).toMatchObject({ kind: "assertion", target: "[data-test=item]", expected: "1", actual: "2" });

    const zero = boot(`<ul></ul>`, {}, { assertTimeoutMs: 60 });
    expect((await zero.run(check({ expect: [{ assert: "count", target: "[data-test=item]", value: "0" }] }))).status).toBe("passed");
    const r = await zero.run(check({ expect: [{ assert: "count", target: "[data-test=item]", value: ">=1" }] }));
    expect(r.status).toBe("failed");
    expect(r.failure?.actual).toBe("0");
  });

  it("absent 断言：不存在或不可见都算通过", async () => {
    const empty = boot(`<div></div>`);
    expect((await empty.run(check({ expect: [{ assert: "absent", target: "[data-test=err]" }] }))).status).toBe("passed");
    const hidden = boot(`<div data-test="err" style="display:none">x</div>`);
    expect((await hidden.run(check({ expect: [{ assert: "absent", target: "[data-test=err]" }] }))).status).toBe("passed");
    const shown = boot(`<div data-test="err">x</div>`, {}, { assertTimeoutMs: 60 });
    const r = await shown.run(check({ expect: [{ assert: "absent", target: "[data-test=err]" }] }));
    expect(r.status).toBe("failed");
    expect(r.failure).toMatchObject({ kind: "assertion", target: "[data-test=err]" });
  });

  it("text 断言是包含关系，失败时重试到超时", async () => {
    const b = boot(`<ul></ul>`, {}, { assertTimeoutMs: 400 });
    setTimeout(() => {
      const li = b.doc.createElement("li");
      li.setAttribute("data-test", "item");
      li.textContent = "牛奶 面包";
      b.doc.querySelector("ul")!.appendChild(li);
    }, 80);
    const r = await b.run(check({ expect: [{ assert: "text", target: "[data-test=item]", value: "面包" }] }));
    expect(r.status).toBe("passed");

    const never = boot(`<p data-test="item">别的东西</p>`, {}, { assertTimeoutMs: 60 });
    const f = await never.run(check({ expect: [{ assert: "text", target: "[data-test=item]", value: "面包" }] }));
    expect(f.status).toBe("failed");
    expect(f.failure).toMatchObject({ kind: "assertion", expected: "面包", actual: "别的东西" });
  });

  it("checked 断言", async () => {
    const b = boot(`<input type="checkbox" data-test="ok" checked>`);
    expect((await b.run(check({ expect: [{ assert: "checked", target: "[data-test=ok]", value: true }] }))).status).toBe("passed");
    const r = await b.run(check({ expect: [{ assert: "checked", target: "[data-test=ok]", value: false }] }));
    expect(r.status).toBe("failed");
  });
});

describe("检查判定", () => {
  it("检查中途抛异常时该条 status 为 error，并转发 runtime.error", async () => {
    const b = boot(`<button data-test="add"></button>`);
    b.doc.querySelector("button")!.addEventListener("click", () => {
      throw new Error("点击炸了");
    });
    const r = await b.run(check({ steps: [{ action: "click", target: "[data-test=add]" }] }));
    expect(r.status).toBe("error");
    expect(r.failure).toMatchObject({ kind: "runtime", message: expect.stringContaining("点击炸了") });
    expect(r.id).toBe("c1");
    expect(r.title).toBe("示例检查");
    expect(typeof r.durationMs).toBe("number");
    expect(b.posted).toContainEqual({ source: "openline", type: "runtime.error", message: expect.stringContaining("点击炸了") });
  });

  it("异常发生在检查之外时，不影响后面的检查", async () => {
    const b = boot(`<p data-test="a">x</p>`);
    b.win.dispatchEvent(new b.win.ErrorEvent("error", { message: "加载时的小问题" }));
    const r = await b.run(check({ expect: [{ assert: "visible", target: "[data-test=a]" }] }));
    expect(r.status).toBe("passed");
  });

  it("动作失败时不再执行后续动作和断言", async () => {
    const b = boot(`<p data-test="a">x</p>`, {}, { elementTimeoutMs: 60 });
    const r = await b.run(check({ steps: [{ action: "click", target: "[data-test=none]" }, { action: "wait", value: 0 }], expect: [{ assert: "visible", target: "[data-test=a]" }] }));
    expect(r.status).toBe("failed");
    expect(r.failure?.step).toContain("click");
  });
});

describe("消息通道", () => {
  it("收到 test.run 后执行一条检查并回传 test.result", async () => {
    const b = boot(`<p data-test="item">你好</p>`);
    b.message({
      source: "openline",
      type: "test.run",
      check: check({ id: "c9", title: "显示问候", expect: [{ assert: "text", target: "[data-test=item]", value: "你好" }] }),
    });
    const r = await waitResult(b.posted, "c9");
    expect(r).toMatchObject({ id: "c9", title: "显示问候", status: "passed" });
    expect(typeof r.durationMs).toBe("number");
  });

  it("忽略不带 source: openline 的来信，也不处理别的类型", async () => {
    const b = boot(`<p data-test="item">你好</p>`);
    b.message({ source: "other", type: "test.run", check: check({ id: "c2" }) });
    b.message({ source: "openline", type: "whatever", check: check({ id: "c3" }) });
    b.message("plain string");
    await sleep(40);
    expect(b.posted.filter((m) => m.type === "test.result")).toEqual([]);
  });

  it("运行时正忙时再来一条，直接回传 error 而不是并发执行", async () => {
    const b = boot("");
    const first = b.run(check({ id: "a", steps: [{ action: "wait", value: 120 }] }));
    const second = await b.run(check({ id: "b" }));
    expect(second.status).toBe("error");
    expect(second.id).toBe("b");
    expect((await first).status).toBe("passed");
  });
});
