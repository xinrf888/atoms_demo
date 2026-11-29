import type { AppSource, Design, ModelStage, PromptRecord, Spec, StageErrorCode, TestPlan, TestReport, Usage } from "@/lib/types";

/**
 * 框架层的接口（ADR-0006）。平台决定先做哪一步、什么时候停；引擎只决定"每一步的产出物怎么来"。
 */

export interface StageInput {
  /** create 是从头做；update 是在已有产出物上改 */
  mode: "create" | "update";
  /** 用户的想法（新建时） */
  idea?: string;
  /** 追加修改的话 */
  request?: string;
  /** 关卡上"改一下"的话 */
  feedback?: string;
  spec?: Spec;
  testPlan?: TestPlan;
  design?: Design;
  /** 上一版代码，完整的 HTML 文档 */
  appHtml?: string;
  /** 打回时的验收报告 */
  report?: TestReport;
}

export type StageContent = Spec | TestPlan | Design | AppSource;

export interface StageOutput {
  content: StageContent;
  /** 给不懂代码的人看的一句话 */
  summary: string;
  prompt: PromptRecord;
  usage: Usage;
}

/** 引擎里出的、平台需要告诉用户的错误。message 是给用户看的大白话。 */
export class EngineError extends Error {
  constructor(
    public readonly code: StageErrorCode,
    message: string,
    public readonly retryable = true,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

export interface Engine {
  id: string;
  produce(kind: ModelStage, input: StageInput, onDelta?: (chunk: string) => void): Promise<StageOutput>;
}
