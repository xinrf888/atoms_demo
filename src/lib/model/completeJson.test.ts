import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ArtifactValidationError, completeJson, extractJson } from "./completeJson";
import { createFakeModelClient } from "./fake";
import type { Usage } from "@/lib/types";

const Schema = z.object({ name: z.string(), count: z.number() });

describe("extractJson", () => {
  it("裸 JSON", () => {
    expect(extractJson('  {"a":1,"b":[1,2,3]}  ')).toEqual({ a: 1, b: [1, 2, 3] });
  });

  it("Markdown 围栏包裹的 JSON", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("JSON 前后有说明文字", () => {
    expect(extractJson('好的，这是你要的结果：\n{"a":{"b":[1,2]}}\n希望对你有帮助！')).toEqual({
      a: { b: [1, 2] },
    });
  });

  it("围栏和说明文字同时存在", () => {
    expect(extractJson('以下是规格：\n```json\n{"a":true}\n```\n以上。')).toEqual({ a: true });
  });

  it("优先取第一个配平的对象，忽略字符串里的花括号", () => {
    const text = '前缀 {"s":"里面有 } 和 { 花括号","n":1} 后缀 {"x":2}';
    expect(extractJson(text)).toEqual({ s: "里面有 } 和 { 花括号", n: 1 });
  });

  it("第一个对象不合法时继续往后找", () => {
    expect(extractJson("用 {name} 模板渲染。 {\"ok\":true}")).toEqual({ ok: true });
  });

  it("取不到时返回 null", () => {
    expect(extractJson("")).toBeNull();
    expect(extractJson("这里没有 JSON")).toBeNull();
    expect(extractJson("{\"a\":")).toBeNull();
    expect(extractJson("```json\n没有内容\n```")).toBeNull();
  });
});

describe("completeJson", () => {
  const usage = (i: number, o: number, l: number): Usage => ({ inputTokens: i, outputTokens: o, latencyMs: l });
  const REQ = { system: "你是产品经理", prompt: "输出规格 JSON", schema: Schema, maxTokens: 500 };

  it("第一次就合格：只调用一次，返回值、用量和提示词都来自这一次", async () => {
    const model = createFakeModelClient([{ text: '{"name":"待办","count":3}', usage: usage(10, 5, 100) }]);
    const out = await completeJson(model, REQ);
    expect(out.value).toEqual({ name: "待办", count: 3 });
    expect(out.usage).toEqual(usage(10, 5, 100));
    expect(out.prompt).toEqual({ system: "你是产品经理", prompt: "输出规格 JSON" });
    expect(model.calls).toHaveLength(1);
  });

  it("第一次不合格、第二次合格：第二次请求带上格式错误和上次输出，用量加总，提示词记录两次", async () => {
    const model = createFakeModelClient([
      { text: '{"name":"待办"}', usage: usage(10, 5, 100) },
      { text: '```json\n{"name":"待办","count":3}\n```', usage: usage(20, 8, 50) },
    ]);
    const out = await completeJson(model, REQ);

    expect(out.value).toEqual({ name: "待办", count: 3 });
    expect(model.calls).toHaveLength(2);

    const second = model.calls[1];
    expect(second.system).toBe("你是产品经理");
    expect(second.maxTokens).toBe(500);
    expect(second.prompt).toContain("输出规格 JSON"); // 原始要求还在
    expect(second.prompt).toContain("count"); // 校验错误指出了缺的字段
    expect(second.prompt).toContain('{"name":"待办"}'); // 上次的输出
    expect(second.prompt).toContain("只输出");

    expect(out.usage).toEqual(usage(30, 13, 150));

    const lines = out.prompt.prompt.split("\n");
    expect(lines.filter((l) => l.trim() === "---")).toHaveLength(1);
    expect(out.prompt.prompt.indexOf("输出规格 JSON")).toBeLessThan(out.prompt.prompt.lastIndexOf("输出规格 JSON"));
    expect(out.prompt.prompt).toContain("count");
  });

  it("两次都不合格：抛 ArtifactValidationError，带面向人的错误文本", async () => {
    const model = createFakeModelClient([
      { text: '{"name":"待办"}', usage: usage(1, 1, 1) },
      { text: '{"name":"待办","count":"三"}', usage: usage(1, 1, 1) },
    ]);
    const err = await completeJson(model, REQ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactValidationError);
    const invalid = err as ArtifactValidationError;
    expect(invalid.message).toMatch(/格式/);
    expect(invalid.issues).toContain("count");
    expect(model.calls).toHaveLength(2);
  });

  it("第一次输出里根本没有 JSON：第二次请求说明没找到 JSON", async () => {
    const model = createFakeModelClient(["我觉得不需要 JSON。", '{"name":"x","count":1}']);
    const out = await completeJson(model, REQ);
    expect(out.value).toEqual({ name: "x", count: 1 });
    expect(model.calls[1].prompt).toContain("JSON");
  });

  it("把 signal 原样传给模型", async () => {
    const model = createFakeModelClient(['{"name":"x","count":1}']);
    const ctrl = new AbortController();
    await completeJson(model, { ...REQ, signal: ctrl.signal });
    expect(model.calls[0].signal).toBe(ctrl.signal);
  });
});
