import { describe, expect, it, vi } from "vitest";
import {
  ModelTimeoutError,
  ModelUnavailableError,
  createAnthropicCompatClient,
} from "./anthropicCompat";
import type { ModelRequest } from "./types";

type SseEvent = [event: string, data: Record<string, unknown>];
type Call = { url: string; init: RequestInit };

const REQ: ModelRequest = { system: "系统", prompt: "写点东西", maxTokens: 256 };

const OPTS = { baseUrl: "https://example.test/api/", apiKey: "secret-key", model: "test-model" };
const noSleep = () => vi.fn<(ms: number) => Promise<void>>(async () => {});

function sseText(events: SseEvent[]): string {
  return events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** 把 SSE 文本切成固定大小的字节块，模拟网络分片把一行拆开的情况 */
function sseResponse(events: SseEvent[], chunkSize = 7): Response {
  const bytes = new TextEncoder().encode(sseText(events));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function messageEvents(deltas: string[], inputTokens = 12, outputTokens = 7): SseEvent[] {
  return [
    ["message_start", { type: "message_start", message: { id: "m1", usage: { input_tokens: inputTokens, output_tokens: 1 } } }],
    ...deltas.map((text): SseEvent => [
      "content_block_delta",
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    ]),
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: outputTokens } }],
    ["message_stop", { type: "message_stop" }],
  ];
}

function okResponse(text: string, input = 12, output = 7): Response {
  return new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      content: [{ type: "text", text }],
      usage: { input_tokens: input, output_tokens: output },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 记录每次调用的 fetch 桩；第 n 次调用交给 handler 决定返回什么 */
function stubFetch(handler: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn: typeof fetch = async (input, init) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { fetch: fn, calls };
}

/** 像真的 fetch：signal 中止时以取消原因拒绝；拿到时已经中止就立刻拒绝 */
function hangUntilAborted(call: Call): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = call.init.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason));
  });
}

function headers(call: Call): Headers {
  return new Headers(call.init.headers);
}

function body(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

describe("createAnthropicCompatClient · 请求", () => {
  it("地址是 {baseUrl}/v1/messages，请求头带 x-api-key 和 anthropic-version", async () => {
    const stub = stubFetch(() => okResponse("好"));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    await client.complete(REQ);
    const call = stub.calls[0];
    expect(call.url).toBe("https://example.test/api/v1/messages");
    expect(call.init.method).toBe("POST");
    expect(headers(call).get("x-api-key")).toBe("secret-key");
    expect(headers(call).get("anthropic-version")).toBe("2023-06-01");
    expect(headers(call).get("content-type")).toBe("application/json");
    expect(body(call)).toEqual({
      model: "test-model",
      max_tokens: 256,
      system: "系统",
      messages: [{ role: "user", content: "写点东西" }],
    });
  });

  it("流式请求体多一个 stream: true", async () => {
    const stub = stubFetch(() => sseResponse(messageEvents(["a"])));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    await client.stream(REQ, () => {});
    expect(body(stub.calls[0]).stream).toBe(true);
  });

  it("thinking 选项：传了才带 thinking 字段，不传就不带", async () => {
    const stub = stubFetch(() => okResponse("好"));
    const withThinking = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep(), thinking: "disabled" });
    await withThinking.complete(REQ);
    expect(body(stub.calls[0]).thinking).toEqual({ type: "disabled" });

    const without = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    await without.complete(REQ);
    expect("thinking" in body(stub.calls[1])).toBe(false);
  });
});

describe("createAnthropicCompatClient · 非流式", () => {
  it("正文取 content[].text，用量取 usage.input_tokens / output_tokens", async () => {
    const stub = stubFetch(() =>
      new Response(
        JSON.stringify({
          type: "message",
          content: [{ type: "text", text: "你" }, { type: "text", text: "好" }],
          usage: { input_tokens: 12, output_tokens: 7 },
        }),
        { status: 200 },
      ),
    );
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    const out = await client.complete(REQ);
    expect(out.text).toBe("你好");
    expect(out.usage).toMatchObject({ inputTokens: 12, outputTokens: 7 });
    expect(out.usage.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("createAnthropicCompatClient · 流式", () => {
  it("把 text_delta 拼成完整文本，并逐个交给 onDelta；用量来自 message_start 和 message_delta", async () => {
    const deltas = ["你好", "，世", "界"];
    const stub = stubFetch(() => sseResponse(messageEvents(deltas, 31, 9), 3));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    const received: string[] = [];
    const out = await client.stream(REQ, (chunk) => received.push(chunk));
    expect(out.text).toBe("你好，世界");
    expect(received).toEqual(deltas);
    expect(out.usage).toMatchObject({ inputTokens: 31, outputTokens: 9 });
    expect(out.usage.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("message_start 里 input_tokens 为 0 时，用 message_delta 里的 input_tokens 补上", async () => {
    const events: SseEvent[] = [
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 0, output_tokens: 0 } } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "好" } }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 31, output_tokens: 9 } }],
    ];
    const stub = stubFetch(() => sseResponse(events));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    const out = await client.stream(REQ, () => {});
    expect(out.usage).toMatchObject({ inputTokens: 31, outputTokens: 9 });
  });

  it("已经吐出片段后出错：不再重试，抛 ModelUnavailableError", async () => {
    const encoder = new TextEncoder();
    const first = sseText(messageEvents(["部分"]).slice(0, 2)); // message_start + 第一个 delta
    const stub = stubFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(first));
              setTimeout(() => controller.error(new Error("连接中断")), 5);
            },
          }),
          { status: 200 },
        ),
    );
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep });
    const received: string[] = [];
    await expect(client.stream(REQ, (c) => received.push(c))).rejects.toBeInstanceOf(ModelUnavailableError);
    expect(received).toEqual(["部分"]);
    expect(stub.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("吐出片段之前遇到 429：重试后成功", async () => {
    const stub = stubFetch((_c, n) => (n === 1 ? new Response("busy", { status: 429 }) : sseResponse(messageEvents(["好"]))));
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep });
    const out = await client.stream(REQ, () => {});
    expect(out.text).toBe("好");
    expect(stub.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("流里的 error 事件（过载）在没吐片段时视为可重试", async () => {
    const broken: SseEvent[] = [
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 3, output_tokens: 0 } } }],
      ["error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }],
    ];
    const stub = stubFetch((_c, n) => (n === 1 ? sseResponse(broken) : sseResponse(messageEvents(["好"]))));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    const out = await client.stream(REQ, () => {});
    expect(out.text).toBe("好");
    expect(stub.calls).toHaveLength(2);
  });
});

describe("createAnthropicCompatClient · 重试与错误", () => {
  it("429 重试一次后成功，退避 1 秒", async () => {
    const stub = stubFetch((_c, n) => (n === 1 ? new Response("busy", { status: 429 }) : okResponse("第二次成功")));
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep });
    const out = await client.complete(REQ);
    expect(out.text).toBe("第二次成功");
    expect(stub.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("429 重试两次仍失败：抛 ModelUnavailableError，带状态码和正文前 300 字", async () => {
    const longBody = "限流了".padEnd(400, "x");
    const stub = stubFetch(() => new Response(longBody, { status: 429 }));
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep });
    const err = await client.complete(REQ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
    const unavailable = err as ModelUnavailableError;
    expect(unavailable.status).toBe(429);
    expect(unavailable.body).toHaveLength(300);
    expect(unavailable.message).toContain("429");
    expect(stub.calls).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 3000]);
  });

  it("5xx 会重试；其他 4xx 直接抛错不重试", async () => {
    const stub5xx = stubFetch((_c, n) => (n === 1 ? new Response("oops", { status: 503 }) : okResponse("恢复")));
    const client5xx = createAnthropicCompatClient({ ...OPTS, fetch: stub5xx.fetch, sleep: noSleep() });
    expect((await client5xx.complete(REQ)).text).toBe("恢复");
    expect(stub5xx.calls).toHaveLength(2);

    const stub400 = stubFetch(() => new Response("bad request", { status: 400 }));
    const sleep = noSleep();
    const client400 = createAnthropicCompatClient({ ...OPTS, fetch: stub400.fetch, sleep });
    const err = await client400.complete(REQ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect((err as ModelUnavailableError).status).toBe(400);
    expect(stub400.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("网络错误重试用尽后抛 ModelUnavailableError", async () => {
    const stub = stubFetch(() => Promise.reject(new TypeError("fetch failed")));
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep() });
    await expect(client.complete(REQ)).rejects.toBeInstanceOf(ModelUnavailableError);
    expect(stub.calls).toHaveLength(3);
  });

  it("超时：中止请求并抛 ModelTimeoutError，不重试", async () => {
    const stub = stubFetch(hangUntilAborted);
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep, timeoutMs: 20 });
    await expect(client.complete(REQ)).rejects.toBeInstanceOf(ModelTimeoutError);
    expect(stub.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("超时是整次调用的总预算：重试后的那一次不会重新计时", async () => {
    const stub = stubFetch((call, n) => (n === 1 ? new Response("busy", { status: 429 }) : hangUntilAborted(call)));
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep, timeoutMs: 60 });
    const started = Date.now();
    await expect(client.complete(REQ)).rejects.toBeInstanceOf(ModelTimeoutError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(stub.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("调用方主动取消：抛出取消原因，不当作超时", async () => {
    const stub = stubFetch(hangUntilAborted);
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep: noSleep(), timeoutMs: 5_000 });
    const ctrl = new AbortController();
    ctrl.abort(new Error("用户取消了运行"));
    const err = await client.complete({ ...REQ, signal: ctrl.signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("用户取消了运行");
    expect(err).not.toBeInstanceOf(ModelTimeoutError);
    expect(stub.calls).toHaveLength(1);
  });

  it("maxRetries 设为 0 时不重试", async () => {
    const stub = stubFetch(() => new Response("busy", { status: 429 }));
    const sleep = noSleep();
    const client = createAnthropicCompatClient({ ...OPTS, fetch: stub.fetch, sleep, maxRetries: 0 });
    await expect(client.complete(REQ)).rejects.toBeInstanceOf(ModelUnavailableError);
    expect(stub.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
