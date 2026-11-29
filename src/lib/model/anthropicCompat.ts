/**
 * Anthropic 兼容 Messages 接口的客户端（ADR-0006：任何兼容端点都能接，不绑定某家模型）。
 *
 * - 非流式：正文在 content[].text，用量在 usage.input_tokens / usage.output_tokens。
 * - 流式：SSE。content_block_delta 的 delta.text 是文本片段；message_start 带输入用量；message_delta 带累计输出用量。
 * - 出错：超时抛 ModelTimeoutError；网络错误、429、5xx 最多重试 maxRetries 次（退避 1 秒、3 秒）；
 *   其他 4xx 直接抛 ModelUnavailableError。流式一旦已经向外吐过片段就不再重试。
 */
import type { ModelClient, ModelRequest, ModelResponse } from "./types";

const ANTHROPIC_VERSION = "2023-06-01";
/** 第 n 次重试前等待的时间；重试次数超过数组长度时用最后一档 */
const RETRY_BACKOFF_MS = [1_000, 3_000];
/** 默认按最长的阶段（代码 240 秒）设；调用方按阶段传更小的值 */
const DEFAULT_TIMEOUT_MS = 240_000;
const DEFAULT_MAX_RETRIES = 2;
const ERROR_BODY_MAX_CHARS = 300;

export class ModelTimeoutError extends Error {
  constructor(message = "模型响应超时") {
    super(message);
    this.name = "ModelTimeoutError";
  }
}

export class ModelUnavailableError extends Error {
  /** HTTP 状态码；网络错误时为 undefined */
  readonly status: number | undefined;
  /** 响应正文的前 300 个字符 */
  readonly body: string | undefined;

  constructor(message: string, info: { status?: number; body?: string } = {}) {
    super(message);
    this.name = "ModelUnavailableError";
    this.status = info.status;
    this.body = info.body;
  }
}

export interface AnthropicCompatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  /** 整次调用（含所有重试和退避等待）的总超时，毫秒；小于等于 0 表示不限时 */
  timeoutMs?: number;
  /** 网络错误、429、5xx 的最多重试次数 */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * 是否让模型先"思考"再回答。不传就用端点默认值。
   * 实测默认模式下模型会先花几千到上万 token 思考，流式输出要等一两分钟才出第一个字（见 docs/probe-result.md）；
   * 写代码这种长输出建议传 "disabled"。
   */
  thinking?: "enabled" | "disabled";
}

/** 一次尝试内部的失败，还没决定要不要重试；只在模块内部流转 */
class AttemptFailure extends Error {
  readonly kind: "network" | "http" | "stream" | "protocol";
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly body: string | undefined;

  constructor(
    kind: "network" | "http" | "stream" | "protocol",
    retryable: boolean,
    info: { status?: number; body?: string } = {},
    options?: { cause?: unknown },
  ) {
    super(info.body ?? kind, options);
    this.kind = kind;
    this.retryable = retryable;
    this.status = info.status;
    this.body = info.body;
  }
}

/** 安全地按路径取值，任何一层不是对象都返回 undefined */
function path(obj: unknown, ...keys: string[]): unknown {
  let cur: unknown = obj;
  for (const k of keys) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function extractText(body: unknown): string {
  const content = path(body, "content");
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const t = path(block, "text");
      return typeof t === "string" ? t : "";
    })
    .join("");
}

/** 200 但正文是 { type: "error", error: { message } } 的情况 */
function errorEnvelopeMessage(body: unknown): string | undefined {
  if (path(body, "type") !== "error") return undefined;
  const message = path(body, "error", "message");
  return typeof message === "string" ? message : "模型返回了错误";
}

/** 逐行解析 SSE，按空行切事件，一行被网络分片拆开也没关系 */
async function readSse(res: Response, onEvent: (type: string, data: unknown) => void): Promise<void> {
  if (!res.body) throw new AttemptFailure("protocol", false, { body: "响应没有正文" });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (block: string) => {
    let type = "";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join("\n");
    if (raw.trim() === "[DONE]") return;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return; // 不是 JSON 的数据行（注释、心跳）直接跳过
    }
    const declared = path(data, "type");
    onEvent(type || (typeof declared === "string" ? declared : "message"), data);
  };

  for (;;) {
    let chunk: Uint8Array;
    try {
      const { value, done } = await reader.read();
      if (done) break;
      chunk = value;
    } catch (e) {
      throw new AttemptFailure("network", true, {}, { cause: e });
    }
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      dispatch(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 2);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) dispatch(buffer);
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new DOMException("请求已取消", "AbortError");
}

function toUnavailableError(e: AttemptFailure, retries: number, emitted: number): ModelUnavailableError {
  const tried = retries > 0 ? `，已重试 ${retries} 次` : "";
  switch (e.kind) {
    case "http":
      return new ModelUnavailableError(`模型服务返回 HTTP ${e.status}${tried}`, {
        status: e.status,
        body: e.body,
      });
    case "stream":
      return new ModelUnavailableError(`模型服务在输出过程中报错：${e.body ?? "未知错误"}${tried}`, {
        body: e.body,
      });
    case "protocol":
      return new ModelUnavailableError("模型返回了无法解析的响应", { body: e.body });
    default:
      if (emitted > 0) return new ModelUnavailableError("模型输出中途中断");
      const cause = e.cause instanceof Error ? e.cause.message : "";
      return new ModelUnavailableError(`连接模型服务失败${tried}${cause ? `：${cause}` : ""}`);
  }
}

export function createAnthropicCompatClient(opts: AnthropicCompatOptions): ModelClient {
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/v1/messages`;
  const fetchImpl = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const post = async (req: ModelRequest, signal: AbortSignal, stream: boolean): Promise<Response> => {
    const payload: Record<string, unknown> = {
      model: opts.model,
      max_tokens: req.maxTokens,
      system: req.system,
      messages: [{ role: "user", content: req.prompt }],
    };
    if (stream) payload.stream = true;
    if (opts.thinking) payload.thinking = { type: opts.thinking };
    try {
      return await fetchImpl(url, {
        method: "POST",
        headers: {
          "x-api-key": opts.apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "content-type": "application/json",
          accept: stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (e) {
      throw new AttemptFailure("network", true, {}, { cause: e });
    }
  };

  /** 非 2xx 转成 AttemptFailure；429 和 5xx 可重试，其他 4xx 不可重试 */
  const ensureOk = async (res: Response): Promise<Response> => {
    if (res.ok) return res;
    let text = "";
    try {
      text = await res.text();
    } catch {
      text = "";
    }
    throw new AttemptFailure("http", res.status === 429 || res.status >= 500, {
      status: res.status,
      body: text.slice(0, ERROR_BODY_MAX_CHARS),
    });
  };

  /** 带超时、取消和重试地执行一次模型调用。超时是整次调用的总预算，重试和退避等待都算在里面 */
  const run = async (
    req: ModelRequest,
    fn: (signal: AbortSignal, state: { emitted: number }) => Promise<ModelResponse>,
  ): Promise<ModelResponse> => {
    const started = Date.now();
    const deadline = timeoutMs > 0 ? started + timeoutMs : Number.POSITIVE_INFINITY;
    const timeoutError = () => new ModelTimeoutError(`模型在 ${Math.round(timeoutMs / 1000)} 秒内没有完成响应`);
    const state = { emitted: 0 };
    let retries = 0;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeoutError();
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) onOuterAbort();
        else req.signal.addEventListener("abort", onOuterAbort, { once: true });
      }
      let timedOut = false;
      const timer = Number.isFinite(remaining)
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, remaining)
        : undefined;
      try {
        const result = await fn(controller.signal, state);
        return { ...result, usage: { ...result.usage, latencyMs: Date.now() - started } };
      } catch (e) {
        if (timedOut) throw timeoutError();
        if (req.signal?.aborted) throw abortReason(req.signal);
        // 不是本模块产生的错误（比如调用方的 onDelta 抛了）原样抛出
        if (!(e instanceof AttemptFailure)) throw e;
        if (!e.retryable || retries >= maxRetries || state.emitted > 0) {
          throw toUnavailableError(e, retries, state.emitted);
        }
        retries += 1;
      } finally {
        if (timer) clearTimeout(timer);
        req.signal?.removeEventListener("abort", onOuterAbort);
      }
      await sleep(RETRY_BACKOFF_MS[Math.min(retries - 1, RETRY_BACKOFF_MS.length - 1)]);
    }
  };

  return {
    async complete(req) {
      return run(req, async (signal) => {
        const res = await ensureOk(await post(req, signal, false));
        let raw: string;
        try {
          raw = await res.text();
        } catch (e) {
          throw new AttemptFailure("network", true, {}, { cause: e });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new AttemptFailure("protocol", false, { body: raw.slice(0, ERROR_BODY_MAX_CHARS) });
        }
        const envelope = errorEnvelopeMessage(parsed);
        if (envelope) throw new AttemptFailure("protocol", false, { body: envelope });
        return {
          text: extractText(parsed),
          usage: {
            inputTokens: finiteNumber(path(parsed, "usage", "input_tokens")) ?? 0,
            outputTokens: finiteNumber(path(parsed, "usage", "output_tokens")) ?? 0,
            latencyMs: 0,
          },
        };
      });
    },

    async stream(req, onDelta) {
      return run(req, async (signal, state) => {
        const res = await ensureOk(await post(req, signal, true));
        const usage = { inputTokens: 0, outputTokens: 0, latencyMs: 0 };
        let text = "";
        await readSse(res, (type, data) => {
          if (type === "message_start") {
            const n = finiteNumber(path(data, "message", "usage", "input_tokens"));
            if (n !== undefined) usage.inputTokens = n;
          } else if (type === "content_block_delta") {
            const piece = path(data, "delta", "text");
            if (typeof piece === "string" && piece.length > 0) {
              text += piece;
              state.emitted += 1;
              onDelta(piece);
            }
          } else if (type === "message_delta") {
            // output_tokens 是累计值；有的端点把 input_tokens 放在这里而不是 message_start
            const out = finiteNumber(path(data, "usage", "output_tokens"));
            if (out !== undefined) usage.outputTokens = out;
            const input = finiteNumber(path(data, "usage", "input_tokens"));
            if (input !== undefined) usage.inputTokens = input;
          } else if (type === "error") {
            const errorType = path(data, "error", "type");
            const message = path(data, "error", "message");
            throw new AttemptFailure("stream", errorType === "overloaded_error", {
              body: typeof message === "string" ? message : String(errorType ?? "未知错误"),
            });
          }
        });
        return { text, usage };
      });
    },
  };
}
