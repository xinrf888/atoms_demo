/**
 * 结构化输出：调用模型、宽容提取 JSON、用 zod 校验；不合格时把格式错误拼进第二次请求修正一次。
 */
import { z, type ZodType } from "zod";
import type { PromptRecord, Usage } from "@/lib/types";
import type { ModelClient, ModelRequest } from "./types";

/** 两次请求之间记录里的分隔线 */
const SEPARATOR = "\n\n---\n\n";
/** 修正请求里最多带多长的上次输出 */
const PREVIOUS_OUTPUT_MAX_CHARS = 6_000;

type Parsed = { ok: true; value: unknown } | { ok: false };

function tryParse(text: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function closes(open: string, close: string): boolean {
  return (open === "{" && close === "}") || (open === "[" && close === "]");
}

/**
 * 宽容提取：裸 JSON、Markdown 围栏包裹、前后有说明文字都能取到。
 * 优先取第一个配平的 `{ … }`（或 `[ … ]`），字符串里的括号不算；第一个不合法就继续往后找。取不到返回 null。
 */
export function extractJson(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const direct = tryParse(trimmed);
  if (direct.ok) return direct.value;

  const stack: string[] = [];
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i += 1; // 跳过转义的下一个字符
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      if (stack.length === 0) start = i;
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      const open = stack.pop();
      if (open === undefined || !closes(open, ch)) {
        stack.length = 0; // 多出来的闭合括号，忽略
        continue;
      }
      if (stack.length === 0 && start >= 0) {
        const candidate = tryParse(text.slice(start, i + 1));
        if (candidate.ok) return candidate.value;
        start = -1;
      }
    }
  }
  return null;
}

type Check<T> = { ok: true; value: T } | { ok: false; reason: string; problem: string };

function check<T>(schema: ZodType<T>, text: string): Check<T> {
  const parsed = extractJson(text);
  if (parsed === null) {
    return { ok: false, reason: "没有输出 JSON", problem: "没有在输出里找到 JSON 对象。" };
  }
  const result = schema.safeParse(parsed);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, reason: "字段或类型不对", problem: z.prettifyError(result.error) };
}

/** 修正请求：原始要求 + 上次输出 + 校验错误，要求只输出修正后的 JSON */
export function buildFixPrompt(originalPrompt: string, previousOutput: string, problem: string): string {
  const previous = previousOutput.trim()
    ? previousOutput.slice(0, PREVIOUS_OUTPUT_MAX_CHARS)
    : "（空）";
  return [
    originalPrompt,
    "你上一次的输出没有通过格式校验，请修正后重新输出。",
    `上一次的输出：\n${previous}`,
    `校验错误：\n${problem}`,
    "要求：只输出修正后的 JSON 本身，不要解释，不要 Markdown 围栏，不要任何多余文字。",
  ].join("\n\n");
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    latencyMs: a.latencyMs + b.latencyMs,
  };
}

/** 修正一次后仍不合格时抛出；message 给用户看，issues 是校验错误的原文 */
export class ArtifactValidationError extends Error {
  readonly issues: string;

  constructor(message: string, issues: string) {
    super(message);
    this.name = "ArtifactValidationError";
    this.issues = issues;
  }
}

export interface CompleteJsonRequest<T> {
  system: string;
  prompt: string;
  schema: ZodType<T>;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface CompleteJsonResult<T> {
  value: T;
  /** 两次调用的 token 用量加总 */
  usage: Usage;
  /** 发生了修正时，两次请求文本用分隔线隔开记录 */
  prompt: PromptRecord;
}

export async function completeJson<T>(model: ModelClient, req: CompleteJsonRequest<T>): Promise<CompleteJsonResult<T>> {
  const base: ModelRequest = { system: req.system, prompt: req.prompt, maxTokens: req.maxTokens, signal: req.signal };

  const first = await model.complete(base);
  const firstCheck = check(req.schema, first.text);
  if (firstCheck.ok) {
    return { value: firstCheck.value, usage: first.usage, prompt: { system: req.system, prompt: req.prompt } };
  }

  const fixPrompt = buildFixPrompt(req.prompt, first.text, firstCheck.problem);
  const second = await model.complete({ ...base, prompt: fixPrompt });
  const secondCheck = check(req.schema, second.text);
  if (secondCheck.ok) {
    return {
      value: secondCheck.value,
      usage: addUsage(first.usage, second.usage),
      prompt: {
        system: req.system,
        prompt: `【第 1 次请求】\n${req.prompt}${SEPARATOR}【第 2 次请求：修正格式】\n${fixPrompt}`,
      },
    };
  }

  throw new ArtifactValidationError(
    `模型返回的内容格式不正确（${secondCheck.reason}），自动修正一次后仍然不对。`,
    secondCheck.problem,
  );
}
