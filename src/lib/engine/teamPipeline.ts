import { parseAppHtml } from "@/lib/artifacts/html";
import { DesignSchema, SpecSchema, TestPlanSchema } from "@/lib/artifacts/schemas";
import { LIMITS } from "@/lib/config";
import { ArtifactValidationError, FallbackSummary, ModelUnavailableError, completeJson, isPlainSummary } from "@/lib/model";
import type { ModelClient } from "@/lib/model";
import type { ModelStage, PromptRecord } from "@/lib/types";
import { addUsage, fillMissingHooks } from "./hooks";
import { SYSTEM, buildPrompt } from "./prompts";
import { EngineError, type Engine, type StageContent, type StageInput, type StageOutput } from "./types";

/**
 * 团队流水线引擎（ADR-0001、ADR-0006）：每个阶段一次聚焦的模型调用。
 * 平台决定顺序和关卡；这里只管"每一步的产出物怎么来"。
 */

export interface PipelineOptions {
  /** 每一步的超时；测试里可以调短 */
  timeoutMs?: number;
}

const SCHEMAS = { spec: SpecSchema, test_plan: TestPlanSchema, design: DesignSchema } as const;

/** 给用户看的错误消息，不暴露技术细节 */
function translate(e: unknown, signal: AbortSignal): unknown {
  if (e instanceof EngineError) return e;
  if (signal.aborted) return new EngineError("MODEL_TIMEOUT", "模型这次响应得太慢了，可以重试。");
  if (e instanceof ModelUnavailableError) return new EngineError("MODEL_UNAVAILABLE", "模型服务暂时不可用，可以稍后重试。");
  if (e instanceof ArtifactValidationError) return new EngineError("ARTIFACT_INVALID", "模型给出的内容格式不对，可以重试。");
  return e;
}

export function createTeamPipeline(model: ModelClient, opts: PipelineOptions = {}): Engine {
  async function run<T>(kind: ModelStage, prompt: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(opts.timeoutMs ?? LIMITS.stageTimeoutMs[kind]);
    try {
      return await fn(signal);
    } catch (e) {
      throw translate(e, signal);
    }
  }

  /** 需求、验收计划、设计：模型输出一份 JSON，带上给用户看的 summary */
  async function jsonStage(kind: "spec" | "test_plan" | "design", prompt: string): Promise<StageOutput> {
    return run(kind, prompt, async (signal) => {
      const out = await completeJson<Record<string, unknown>>(model, {
        system: SYSTEM[kind],
        prompt,
        schema: SCHEMAS[kind] as never,
        maxTokens: LIMITS.maxTokens[kind],
        signal,
      });
      const { summary, ...content } = out.value;
      return {
        content: content as unknown as StageContent,
        summary: typeof summary === "string" && isPlainSummary(summary) ? summary : FallbackSummary[kind],
        prompt: out.prompt,
        usage: out.usage,
      };
    });
  }

  /**
   * 代码、打回：模型流式输出一份完整的 HTML，由平台解析。
   * 解析之后有一个用户看不到的内部步骤：验收要求的 data-test 钩子缺了就先补上（补丁 → 整份重写），
   * 都不行就原样返回，交给后面的静态检查和打回。补钩子的 token 用量并进本阶段的 usage。
   */
  async function htmlStage(kind: "code" | "fix", input: StageInput, prompt: string, onDelta?: (chunk: string) => void): Promise<StageOutput> {
    return run(kind, prompt, async (signal) => {
      const { text, usage } = await model.stream({ system: SYSTEM[kind], prompt, maxTokens: LIMITS.maxTokens[kind], signal }, onDelta ?? (() => {}));
      const app = parseAppHtml(text);
      if (!app) throw new EngineError("ARTIFACT_INVALID", "工程师这次没有写出可用的页面，可以重试。");
      const promptRecord: PromptRecord = { system: SYSTEM[kind], prompt };
      const filled = await fillMissingHooks(model, app, input.testPlan, signal);
      return { content: filled.app, summary: FallbackSummary[kind], prompt: promptRecord, usage: addUsage(usage, filled.usage) };
    });
  }

  return {
    id: "team-pipeline",
    produce(kind, input, onDelta) {
      const prompt = buildPrompt(kind, input);
      if (kind === "code" || kind === "fix") return htmlStage(kind, input, prompt, onDelta);
      return jsonStage(kind, prompt);
    },
  };
}
