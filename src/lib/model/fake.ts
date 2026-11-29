/**
 * 测试和演示用的假模型客户端：按调用顺序返回预置文本，用完就抛错，并记录每次收到的请求。
 */
import type { Usage } from "@/lib/types";
import type { ModelClient, ModelRequest } from "./types";

export type FakeResponse = string | { text: string; usage?: Usage };

export interface FakeModelClient extends ModelClient {
  calls: ModelRequest[];
}

const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, latencyMs: 0 };

export function createFakeModelClient(responses: FakeResponse[]): FakeModelClient {
  const queue = [...responses];
  const calls: ModelRequest[] = [];

  const next = (req: ModelRequest): { text: string; usage: Usage } => {
    calls.push(req);
    const item = queue.shift();
    if (item === undefined) {
      throw new Error(`假模型客户端：预置的 ${responses.length} 条回复已用完（第 ${calls.length} 次调用）`);
    }
    if (typeof item === "string") return { text: item, usage: { ...ZERO_USAGE } };
    return { text: item.text, usage: item.usage ?? { ...ZERO_USAGE } };
  };

  return {
    calls,
    async complete(req) {
      return next(req);
    },
    async stream(req, onDelta) {
      const out = next(req);
      const mid = Math.ceil(out.text.length / 2);
      for (const piece of [out.text.slice(0, mid), out.text.slice(mid)]) {
        if (piece) onDelta(piece);
      }
      return out;
    },
  };
}
