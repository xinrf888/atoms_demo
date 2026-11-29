import { describe, expect, it } from "vitest";
import { createFakeModelClient } from "./fake";
import type { ModelRequest } from "./types";

const REQ: ModelRequest = { system: "s", prompt: "p", maxTokens: 10 };

describe("createFakeModelClient", () => {
  it("按顺序返回预置文本，用完后抛错", async () => {
    const model = createFakeModelClient(["一", { text: "二", usage: { inputTokens: 2, outputTokens: 3, latencyMs: 4 } }]);
    expect((await model.complete(REQ)).text).toBe("一");
    const second = await model.complete(REQ);
    expect(second.text).toBe("二");
    expect(second.usage).toEqual({ inputTokens: 2, outputTokens: 3, latencyMs: 4 });
    await expect(model.complete(REQ)).rejects.toThrow();
  });

  it("没给用量时用量为零", async () => {
    const model = createFakeModelClient(["一"]);
    expect((await model.complete(REQ)).usage).toEqual({ inputTokens: 0, outputTokens: 0, latencyMs: 0 });
  });

  it("stream 把文本切成两段吐出，返回完整文本", async () => {
    const model = createFakeModelClient(["abcdef"]);
    const chunks: string[] = [];
    const out = await model.stream(REQ, (c) => chunks.push(c));
    expect(chunks).toEqual(["abc", "def"]);
    expect(out.text).toBe("abcdef");
  });

  it("stream 奇数长度只切一次为空的那段不再吐", async () => {
    const model = createFakeModelClient(["abc", "a"]);
    const chunks: string[] = [];
    await model.stream(REQ, (c) => chunks.push(c));
    expect(chunks).toEqual(["ab", "c"]);
    const single: string[] = [];
    await model.stream(REQ, (c) => single.push(c));
    expect(single).toEqual(["a"]);
  });

  it("记录每次收到的请求", async () => {
    const model = createFakeModelClient(["一", "二"]);
    const ctrl = new AbortController();
    const req: ModelRequest = { system: "系统", prompt: "提示", maxTokens: 99, signal: ctrl.signal };
    await model.complete(req);
    await model.stream({ ...REQ, maxTokens: 7 }, () => {});
    expect(model.calls).toHaveLength(2);
    expect(model.calls[0]).toEqual(req);
    expect(model.calls[1].maxTokens).toBe(7);
  });
});
