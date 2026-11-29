/**
 * 模型层的接口。流水线只依赖这两个类型，具体实现（Anthropic 兼容端点、测试用的假客户端）可以替换（ADR-0006）。
 */
import type { Usage } from "@/lib/types";

export interface ModelRequest {
  system: string;
  prompt: string;
  maxTokens: number;
  /** 调用方取消（比如运行被中断）时中止请求 */
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string;
  usage: Usage;
}

export interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>;
  stream(req: ModelRequest, onDelta: (chunk: string) => void): Promise<ModelResponse>;
}
