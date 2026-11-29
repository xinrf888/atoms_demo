import { describe, expect, it } from "vitest";
import type { TestPlan } from "@/lib/types";
import { parseAppHtml } from "./html";
import { applyPatches, missingHooks, requiredHooks } from "./patches";
import { staticCheck } from "./staticCheck";

const planOf = (...hooks: string[]): TestPlan => ({
  checks: hooks.map((h, i) => ({
    id: `c${i + 1}`,
    title: `检查 ${h}`,
    hooks: [h],
    steps: [{ action: "click", target: `[data-test=${h}]` }],
    expect: [{ assert: "visible", target: `[data-test=${h}]` }],
  })),
});

const PROBLEM_PREFIX = "缺少验收要求的测试钩子：";

/** staticCheck 点名缺的钩子；没有这条问题就返回空数组 */
function namedByStaticCheck(app: ReturnType<typeof parseAppHtml> & object, plan: TestPlan): string[] {
  const p = staticCheck(app, plan).problems.find((s) => s.startsWith(PROBLEM_PREFIX));
  return p ? p.slice(PROBLEM_PREFIX.length).split("、") : [];
}

function appWith(body: string) {
  return parseAppHtml(`<html><body>${body}</body></html>`)!;
}

describe("requiredHooks / missingHooks", () => {
  it("要求的钩子去重并保持首次出现的顺序", () => {
    const plan: TestPlan = {
      checks: [
        { id: "c1", title: "a", hooks: ["list", "item"], steps: [], expect: [] },
        { id: "c2", title: "b", hooks: ["toggle", "item"], steps: [], expect: [] },
        { id: "c3", title: "c", hooks: [], steps: [], expect: [] },
      ],
    };
    expect(requiredHooks(plan)).toEqual(["list", "item", "toggle"]);
    expect(missingHooks(appWith('<ul data-test="list"></ul>'), plan)).toEqual(["item", "toggle"]);
    expect(missingHooks(appWith('<ul data-test="list"><li data-test="item"></li><button data-test="toggle"></button></ul>'), plan)).toEqual([]);
  });

  it("没有验收计划时什么都不缺", () => {
    expect(requiredHooks({ checks: [] })).toEqual([]);
    expect(missingHooks(appWith("<p>x</p>"), { checks: [] })).toEqual([]);
  });

  it("和 staticCheck 判断钩子的口径完全一致", () => {
    const cases: [body: string, hook: string, present: boolean][] = [
      ['<button data-test="add"></button>', "add", true],
      ["<button data-test='add'></button>", "add", true],
      ['<button data-test = "add"></button>', "add", true],
      ['<button data-test\n=\n"add"></button>', "add", true],
      ['<button data-test="address"></button>', "add", false],
      ['<button data-test="add extra"></button>', "add", false],
      ['<button data-address="add"></button>', "add", false],
      ['<button xdata-test="add"></button>', "add", true],
      ['<p>data-test="add"</p>', "add", true],
      ['<script>const s = \'data-test="add"\';</script>', "add", true],
      ['<button data-test="a.b"></button>', "a.b", true],
      ['<button data-test="axb"></button>', "a.b", false],
      ['<button data-test="c++"></button>', "c++", true],
      ['<button data-test="c++"></button>', "c", false],
      ['<button data-test="(x)"></button>', "(x)", true],
      ['<button data-test="xy"></button>', "(x)", false],
    ];
    for (const [body, hook, present] of cases) {
      const app = appWith(body);
      const plan = planOf(hook);
      const mine = missingHooks(app, plan);
      expect(mine, body).toEqual(present ? [] : [hook]);
      expect(namedByStaticCheck(app, plan), body).toEqual(mine);
    }
  });

  it("多个钩子缺失时，点名顺序和 staticCheck 一致", () => {
    const plan = planOf("b", "a", "b", "c");
    const app = appWith('<i data-test="c"></i>');
    expect(missingHooks(app, plan)).toEqual(["b", "a"]);
    expect(namedByStaticCheck(app, plan)).toEqual(["b", "a"]);
  });
});

describe("applyPatches", () => {
  const doc = '<!doctype html><html><body><ul><li>A</li><li>B</li></ul><input placeholder="任务"></body></html>';

  it("按顺序应用，每个补丁只替换第一处", () => {
    const out = applyPatches(doc, [
      { find: "<li>", replace: '<li data-test="item">' },
      { find: '<input placeholder="任务">', replace: '<input data-test="input" placeholder="任务">' },
    ]);
    expect(out).toBe('<!doctype html><html><body><ul><li data-test="item">A</li><li>B</li></ul><input data-test="input" placeholder="任务"></body></html>');
  });

  it("后一个补丁在前一个补丁应用之后的文本里找", () => {
    const out = applyPatches(doc, [
      { find: "<ul>", replace: '<ul data-test="list">' },
      { find: '<ul data-test="list"><li>', replace: '<ul data-test="list"><li data-test="item">' },
    ]);
    expect(out).toContain('<ul data-test="list"><li data-test="item">A</li>');
  });

  it("任何一个 find 在当前文本里找不到，就整体放弃", () => {
    expect(applyPatches(doc, [{ find: "<li>", replace: '<li data-test="item">' }, { find: "<ol>", replace: '<ol data-test="x">' }])).toBeNull();
    expect(applyPatches(doc, [{ find: "", replace: "x" }])).toBeNull();
    // 模型抄 find 时改了大小写，也算对不上
    expect(applyPatches(doc, [{ find: "<LI>", replace: '<LI data-test="item">' }])).toBeNull();
    // find 和 replace 一模一样：什么都没改，原样返回
    expect(applyPatches(doc, [{ find: "<li>", replace: "<li>" }])).toBe(doc);
  });

  it("replace 不是在 find 上只插入字符时，视为改了别的内容，放弃", () => {
    expect(applyPatches(doc, [{ find: "<li>A</li>", replace: '<li data-test="item">B</li>' }])).toBeNull();
    // 模型顺手把 find 里的双引号改成单引号，也算改动
    expect(applyPatches(doc, [{ find: '<input placeholder="任务">', replace: "<input placeholder='任务' data-test='input'>" }])).toBeNull();
    expect(applyPatches(doc, [{ find: "<li>", replace: "" }])).toBeNull();
    expect(applyPatches(doc, [{ find: "<ul>", replace: '<ul class="list" data-test="list">' }])).not.toBeNull();
  });

  it("没有补丁时原样返回", () => {
    expect(applyPatches(doc, [])).toBe(doc);
  });
});
