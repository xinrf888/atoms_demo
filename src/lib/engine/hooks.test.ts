import { describe, expect, it } from "vitest";
import { parseAppHtml } from "@/lib/artifacts/html";
import { missingHooks } from "@/lib/artifacts/patches";
import { staticCheck } from "@/lib/artifacts/staticCheck";
import { createFakeModelClient } from "@/lib/model";
import type { ModelRequest } from "@/lib/model";
import type { AppSource, Spec, TestPlan } from "@/lib/types";
import { addUsage, HOOK_FILL_MAX_TOKENS, fillMissingHooks } from "./hooks";
import { HOOK_FILL_SYSTEM, SYSTEM } from "./prompts";
import { createTeamPipeline } from "./teamPipeline";
import type { StageInput } from "./types";

/**
 * 代码阶段内部步骤：工程师漏了 data-test 钩子时，先打补丁，再整份重写，都不行就原样返回。
 * 全程用假模型，不联网。
 */

const spec: Spec = {
  name: "待办清单",
  oneLiner: "一个简单的待办应用",
  audience: "想理清每天要做的事的人",
  problem: "事情多了容易漏",
  features: [{ id: "f1", title: "添加任务", description: "输入后回车添加", criterion: "输入文字后列表里出现这条任务" }],
  outOfScope: ["登录"],
  assumptions: ["数据只存在本机"],
  data: ["任务列表"],
  redesign: false,
};

const plan: TestPlan = {
  checks: [
    {
      id: "c1",
      title: "能添加任务",
      hooks: ["add", "input"],
      steps: [{ action: "type", target: "[data-test=input]", value: "买牛奶" }, { action: "click", target: "[data-test=add]" }],
      expect: [{ assert: "count", target: "[data-test=item]", value: "1" }],
    },
  ],
};

/** 工程师第一次写的页面：有 add，漏了 input */
const htmlMissingInput = '<!doctype html><html lang="zh-CN"><head><title>待办</title></head><body>\n<input placeholder="输入任务">\n<button data-test="add">添加</button>\n</body></html>';
/** 钩子齐全的页面 */
const htmlComplete = '<!doctype html><html lang="zh-CN"><head><title>待办</title></head><body>\n<input data-test="input" placeholder="输入任务">\n<button data-test="add">添加</button>\n</body></html>';

/** 能对上原文的补丁：find 是 sourceDocument(app) 里逐字出现的那段 */
const goodPatch = JSON.stringify([{ find: '<input placeholder="输入任务">', replace: '<input data-test="input" placeholder="输入任务">' }]);
/** find 对不上原文 */
const badPatch = JSON.stringify([{ find: '<input id="task">', replace: '<input id="task" data-test="input">' }]);
/** find 对得上，但 replace 改了别的内容 */
const alteringPatch = JSON.stringify([{ find: '<input placeholder="输入任务">', replace: "<input data-test='input' placeholder='输入任务'>" }]);
/** 补丁对得上但没加任何钩子 */
const uselessPatch = JSON.stringify([{ find: "<title>待办</title>", replace: '<title data-x="1">待办</title>' }]);

const input: StageInput = { mode: "create", spec, testPlan: plan, design: { layout: [], components: [], dataModel: [], interactions: [], style: { palette: "", font: "", mood: "" }, decisions: [] } };
const parse = (html: string): AppSource => parseAppHtml(html)!;
const report = {
  checks: [{ id: "c1", title: "能添加任务", status: "failed" as const, failure: { step: "0", kind: "action" as const, target: "[data-test=input]", expected: "可输入", actual: "找不到元素", message: "找不到元素" }, durationMs: 3 }],
  runtimeErrors: [],
  passed: 0,
  total: 1,
};

describe("代码阶段自动补齐钩子", () => {
  it("缺一个钩子时发出补丁请求并补齐", async () => {
    const model = createFakeModelClient([htmlMissingInput, { text: goodPatch, usage: { inputTokens: 11, outputTokens: 7, latencyMs: 5 } }]);
    const out = await createTeamPipeline(model).produce("code", input);

    expect(model.calls).toHaveLength(2);
    expect(model.calls[1].system).toBe(HOOK_FILL_SYSTEM);
    expect(model.calls[1].prompt).toContain("缺少的钩子：[data-test=input]");
    expect(model.calls[1].prompt).not.toContain("缺少的钩子：[data-test=input]、[data-test=add]");
    expect(model.calls[1].prompt).toContain('<button data-test="add">');
    // 带上用到这个钩子的检查，以及"字面形式"的要求（实测漏的多是脚本里动态生成的元素）
    expect(model.calls[1].prompt).toContain('"title":"能添加任务"');
    expect(model.calls[1].prompt).toContain("不要用 setAttribute");
    expect(model.calls[1].maxTokens).toBe(HOOK_FILL_MAX_TOKENS.patch);
    expect(model.calls[1].signal).toBeInstanceOf(AbortSignal);

    const app = out.content as AppSource;
    expect(missingHooks(app, plan)).toEqual([]);
    expect(app.bodyHtml).toContain('<input data-test="input" placeholder="输入任务">');
    expect(app.bodyHtml).toContain('<button data-test="add">添加</button>');
    expect(app.styles).toEqual([]);
    expect(staticCheck(app, plan)).toEqual({ ok: true, problems: [] });
    // 两次请求的 token 并进同一个 usage；提示词记录还是工程师那一次的
    expect(out.usage).toEqual({ inputTokens: 11, outputTokens: 7, latencyMs: 5 });
    expect(out.prompt).toEqual({ system: SYSTEM.code, prompt: model.calls[0].prompt });
    expect(out.summary.length).toBeGreaterThan(0);
  });

  it("补丁输出第一次不是合法 JSON 时，修正一次后仍可用", async () => {
    const model = createFakeModelClient([htmlMissingInput, "好的，我来补：[{find: ...}]", goodPatch]);
    const out = await createTeamPipeline(model).produce("code", input);
    expect(model.calls).toHaveLength(3);
    expect(model.calls[2].prompt).toContain("没有通过格式校验");
    expect(missingHooks(out.content as AppSource, plan)).toEqual([]);
  });

  it("find 对不上时放弃补丁，改走整份重写", async () => {
    const model = createFakeModelClient([htmlMissingInput, badPatch, { text: htmlComplete, usage: { inputTokens: 20, outputTokens: 30, latencyMs: 9 } }]);
    const out = await createTeamPipeline(model).produce("code", input);

    expect(model.calls).toHaveLength(3);
    expect(model.calls[2].system).toBe(HOOK_FILL_SYSTEM);
    expect(model.calls[2].prompt).toContain("缺少的钩子：[data-test=input]");
    expect(model.calls[2].prompt).toContain("完整 HTML 文档");
    expect(model.calls[2].maxTokens).toBe(HOOK_FILL_MAX_TOKENS.rewrite);
    expect(model.calls[2].prompt).not.toContain("只输出一个 JSON 数组");
    expect(missingHooks(out.content as AppSource, plan)).toEqual([]);
    expect(out.usage).toEqual({ inputTokens: 20, outputTokens: 30, latencyMs: 9 });
  });

  it("补丁改了别的内容、或者没补上钩子时，同样改走整份重写", async () => {
    for (const patch of [alteringPatch, uselessPatch]) {
      const model = createFakeModelClient([htmlMissingInput, patch, htmlComplete]);
      const out = await createTeamPipeline(model).produce("code", input);
      expect(model.calls, patch).toHaveLength(3);
      expect(model.calls[2].maxTokens, patch).toBe(HOOK_FILL_MAX_TOKENS.rewrite);
      expect(missingHooks(out.content as AppSource, plan), patch).toEqual([]);
    }
  });

  it("两次都不行时原样返回：重写后还是缺钩子", async () => {
    const model = createFakeModelClient([htmlMissingInput, badPatch, htmlMissingInput]);
    const out = await createTeamPipeline(model).produce("code", input);
    expect(model.calls).toHaveLength(3);
    expect(out.content).toEqual(parse(htmlMissingInput));
    expect(missingHooks(out.content as AppSource, plan)).toEqual(["input"]);
  });

  it("两次都不行时原样返回：重写输出的不是 HTML", async () => {
    const model = createFakeModelClient([htmlMissingInput, badPatch, "抱歉，我做不到。"]);
    const out = await createTeamPipeline(model).produce("code", input);
    expect(out.content).toEqual(parse(htmlMissingInput));
  });

  it("两次都不行时原样返回：补钩子时模型出错，阶段也不失败", async () => {
    // 只预置一条回复：第一次补丁请求就没有回复可用，重写也一样
    const model = createFakeModelClient([htmlMissingInput]);
    const out = await createTeamPipeline(model).produce("code", input);
    expect(model.calls).toHaveLength(3);
    expect(out.content).toEqual(parse(htmlMissingInput));
  });

  it("补钩子的调用受阶段超时约束；超时后原样返回，不拖垮阶段", async () => {
    const model = createFakeModelClient([htmlMissingInput]);
    const completes: ModelRequest[] = [];
    model.complete = (req) => {
      completes.push(req);
      return new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(req.signal?.reason), { once: true }));
    };
    const t0 = Date.now();
    const out = await createTeamPipeline(model, { timeoutMs: 80 }).produce("code", input);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(out.content).toEqual(parse(htmlMissingInput));
    // 超时之后就不再尝试重写
    expect(model.calls).toHaveLength(1);
    expect(completes).toHaveLength(1);
  });

  it("不缺钩子时不发额外请求，内容原样返回", async () => {
    const model = createFakeModelClient([htmlComplete]);
    const out = await createTeamPipeline(model).produce("code", input);
    expect(model.calls).toHaveLength(1);
    expect(out.content).toEqual(parse(htmlComplete));
    expect(out.usage).toEqual({ inputTokens: 0, outputTokens: 0, latencyMs: 0 });
  });

  it("没有验收计划时不发额外请求", async () => {
    const model = createFakeModelClient([htmlMissingInput]);
    const out = await createTeamPipeline(model).produce("code", { mode: "create", spec });
    expect(model.calls).toHaveLength(1);
    expect(out.content).toEqual(parse(htmlMissingInput));
  });

  it("fix 阶段同样生效", async () => {
    const model = createFakeModelClient([htmlMissingInput, goodPatch]);
    const out = await createTeamPipeline(model).produce("fix", { mode: "update", spec, testPlan: plan, appHtml: htmlComplete, report });
    expect(model.calls).toHaveLength(2);
    expect(model.calls[0].system).toBe(SYSTEM.fix);
    expect(model.calls[0].prompt).toContain("找不到元素");
    expect(model.calls[1].system).toBe(HOOK_FILL_SYSTEM);
    expect(missingHooks(out.content as AppSource, plan)).toEqual([]);
    expect(out.prompt.system).toBe(SYSTEM.fix);
  });

  it("补钩子用的系统提示词是独立的，不改工程师原本的提示词", () => {
    expect(HOOK_FILL_SYSTEM).toContain("data-test");
    expect(HOOK_FILL_SYSTEM).not.toBe(SYSTEM.code);
    expect(SYSTEM.code).not.toContain("补上");
  });
});

describe("fillMissingHooks / addUsage", () => {
  const app = parse(htmlMissingInput);

  it("返回补齐后的结果、两次尝试的用量之和、以及走了哪条路", async () => {
    const model = createFakeModelClient([badPatch, { text: htmlComplete, usage: { inputTokens: 2, outputTokens: 3, latencyMs: 4 } }]);
    const r = await fillMissingHooks(model, app, plan, new AbortController().signal);
    expect(r.outcome).toBe("rewritten");
    expect(missingHooks(r.app, plan)).toEqual([]);
    expect(r.usage).toEqual({ inputTokens: 2, outputTokens: 3, latencyMs: 4 });
  });

  it("不缺钩子时直接返回同一个对象，不调用模型", async () => {
    const model = createFakeModelClient([]);
    const complete = parse(htmlComplete);
    const r = await fillMissingHooks(model, complete, plan, new AbortController().signal);
    expect(r.outcome).toBe("complete");
    expect(r.app).toBe(complete);
    expect(model.calls).toHaveLength(0);
  });

  it("每次补钩子调用有自己的超时上限，超时算失败", async () => {
    const model = createFakeModelClient([]);
    const completes: ModelRequest[] = [];
    model.complete = (req) => {
      completes.push(req);
      return new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(req.signal?.reason), { once: true }));
    };
    const t0 = Date.now();
    const r = await fillMissingHooks(model, app, plan, new AbortController().signal, { timeoutMs: { patch: 30, rewrite: 30 } });
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r.outcome).toBe("failed");
    expect(r.app).toBe(app);
    expect(r.note).toBe("patch_timeout rewrite_timeout");
    expect(completes).toHaveLength(2);
  });

  it("阶段信号已经中止时不再尝试", async () => {
    const model = createFakeModelClient([]);
    const r = await fillMissingHooks(model, app, plan, AbortSignal.abort());
    expect(r.outcome).toBe("failed");
    expect(model.calls).toHaveLength(0);
  });

  it("addUsage 逐项相加", () => {
    expect(addUsage({ inputTokens: 1, outputTokens: 2, latencyMs: 3 }, { inputTokens: 10, outputTokens: 20, latencyMs: 30 })).toEqual({ inputTokens: 11, outputTokens: 22, latencyMs: 33 });
  });
});
