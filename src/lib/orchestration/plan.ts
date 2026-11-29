import { LIMITS } from "@/lib/config";
import type { ArtifactKind, Entry, Run, StageKind, TestReport } from "@/lib/types";

/**
 * 流程的形状（纯函数，没有任何 IO）。
 * 这里回答"接下来做哪一步""验收不过怎么办""改了一个产出物要作废什么"。
 */

/** 新建时的主线。关卡和打回循环不在这里：它们由 execute 在运行中处理。 */
const BUILD: StageKind[] = ["spec", "test_plan", "design", "code", "test_run"];

/** 一次运行要走的阶段列表。起点由入口决定。 */
export function planStages(entry: Entry, prevRun?: Run | null): StageKind[] {
  switch (entry.type) {
    case "build":
      return [...BUILD];
    case "change":
      // 设计是否重做，要等产品经理看完修改意见才知道，由 execute 在需求之后按需插入
      return ["spec", "test_plan", "code", "test_run"];
    case "rerun":
      if (entry.from === "spec") return ["test_plan", "design", "code", "test_run"];
      if (entry.from === "test_plan") return ["code", "test_run"];
      return ["test_run"];
    case "retry":
      return retryPlan(prevRun);
    case "fix_again":
      return ["fix", "test_run"];
    case "accept":
      return [];
  }
}

/** 重试：沿用上一次运行的顺序，从第一个没完成的阶段接着做 */
function retryPlan(prev: Run | null | undefined): StageKind[] {
  if (!prev || !prev.stages.length) return ["test_run"];
  const order: StageKind[] = [];
  for (const s of prev.stages) if (!order.includes(s.kind)) order.push(s.kind);
  const failed = prev.stages.find((s) => s.status !== "done");
  const idx = failed ? order.indexOf(failed.kind) : -1;
  return idx === -1 ? ["test_run"] : order.slice(idx);
}

/** 验收之后往哪走：发布、打回、还是交给用户决定 */
export function nextAfterTest(report: TestReport, fixCount: number): "release" | "fix" | "attention" {
  if (report.total > 0 && report.passed === report.total) return "release";
  return fixCount < LIMITS.maxFixRounds ? "fix" : "attention";
}

/** 改了一个产出物，要作废并重跑的下游（ADR-0002） */
export function downstreamOf(kind: "spec" | "test_plan" | "app_source"): ArtifactKind[] {
  if (kind === "spec") return ["test_plan", "design", "app_source"];
  if (kind === "test_plan") return ["app_source"];
  return [];
}
