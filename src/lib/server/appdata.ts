import { z } from "zod";
import { LIMITS } from "@/lib/config";
import type { Repo } from "@/lib/db/repo";
import type { StorageOp } from "@/lib/types";
import { fail } from "./http";

/**
 * 生成的应用存在服务端的数据（ADR-0005 的存储垫片）：沙箱里的每次写入都同步到这里。
 */

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 把沙箱发来的一串写操作合并进现有数据，返回新对象 */
export function applyOps(data: Record<string, string>, ops: StorageOp[]): Record<string, string> {
  const out: Record<string, string> = { ...data };
  for (const op of ops) {
    if (op.op === "clear") {
      for (const k of Object.keys(out)) delete out[k];
      continue;
    }
    if (typeof op.key !== "string" || UNSAFE_KEYS.has(op.key)) continue;
    if (op.op === "set" && typeof op.value === "string") out[op.key] = op.value;
    else if (op.op === "remove") delete out[op.key];
  }
  return out;
}

export const OpsSchema = z.object({
  ops: z
    .array(
      z.object({
        op: z.enum(["set", "remove", "clear"]),
        key: z.string().max(200).nullable(),
        value: z.string().max(100_000).nullable(),
      }),
    )
    .max(50),
});

export function syncAppData(repo: Repo, projectId: string, ops: StorageOp[]): void {
  const project = repo.getProject(projectId);
  if (!project) fail(404, "NOT_FOUND", "这个项目不存在。");
  const next = applyOps(project.appData, ops);
  if (new TextEncoder().encode(JSON.stringify(next)).length > LIMITS.maxAppDataBytes) {
    fail(413, "PAYLOAD_TOO_LARGE", "这个应用存的数据太多了，这次没有保存。");
  }
  repo.updateProject(projectId, { appData: next });
}
