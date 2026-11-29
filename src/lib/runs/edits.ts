import { randomUUID } from "node:crypto";
import { parseAppHtml } from "@/lib/artifacts/html";
import { SpecSchema, TestPlanSchema } from "@/lib/artifacts/schemas";
import type { Repo } from "@/lib/db/repo";
import { downstreamOf } from "@/lib/orchestration/plan";
import { fail } from "@/lib/server/http";
import type { ArtifactContent, ArtifactKind, Run } from "@/lib/types";
import type { RunManager } from "./manager";

/**
 * 专业档的修改与恢复（ADR-0002）。这里是把"用户的改动"接到流水线上的地方：
 * 改了什么、因此作废什么、从哪一步重跑。
 */

export type EditableKind = "spec" | "test_plan" | "app_source";

const EDITABLE: EditableKind[] = ["spec", "test_plan", "app_source"];
const LABEL: Record<ArtifactKind, string> = {
  spec: "需求",
  test_plan: "验收计划",
  design: "设计",
  app_source: "代码",
  test_report: "验收报告",
};

function withoutSummary<T extends { summary?: string }>(v: T): Omit<T, "summary"> {
  const out: Record<string, unknown> = { ...v };
  delete out.summary;
  return out as Omit<T, "summary">;
}

/** 校验用户改过的内容。不合格就拒绝，不会弄坏现有的东西。 */
export function parseEditedArtifact(kind: string, body: unknown): ArtifactContent[EditableKind] {
  if (kind === "spec") {
    const r = SpecSchema.safeParse(body);
    if (!r.success) fail(400, "VALIDATION_ERROR", "需求的格式不对，没有保存。");
    return withoutSummary(r.data);
  }
  if (kind === "test_plan") {
    const r = TestPlanSchema.safeParse(body);
    if (!r.success) fail(400, "VALIDATION_ERROR", "验收计划的格式不对，没有保存。");
    return withoutSummary(r.data);
  }
  if (kind === "app_source") {
    const html = (body as { html?: unknown } | null)?.html;
    if (typeof html !== "string") fail(400, "VALIDATION_ERROR", "没有收到代码。");
    const app = parseAppHtml(html);
    if (!app) fail(400, "VALIDATION_ERROR", "这不像一份网页文档，没有保存。");
    return app;
  }
  return fail(400, "VALIDATION_ERROR", "这一项不能直接修改。");
}

export async function editArtifact(
  deps: { repo: Repo; manager: Pick<RunManager, "startRun"> },
  projectId: string,
  kind: string,
  body: unknown,
  visitor: string,
): Promise<Run> {
  const { repo } = deps;
  if (!EDITABLE.includes(kind as EditableKind)) fail(400, "VALIDATION_ERROR", "这一项不能直接修改。");
  if (!repo.getProject(projectId)) fail(404, "NOT_FOUND", "这个项目不存在。");
  if (repo.activeRun(projectId)) fail(409, "CONFLICT", "有步骤正在进行，等它结束再修改。");

  const k = kind as EditableKind;
  const content = parseEditedArtifact(k, body);
  repo.saveArtifact({ projectId, runId: null, kind: k, content, summary: "", prompt: null, usage: null, createdBy: "user" });
  const downstream = downstreamOf(k);
  repo.markStale(projectId, downstream);
  if (k === "spec") repo.updateProject(projectId, { name: (content as ArtifactContent["spec"]).name, oneLiner: (content as ArtifactContent["spec"]).oneLiner });
  repo.addDecision({
    id: randomUUID(),
    projectId,
    source: "user",
    title: `你修改了${LABEL[k]}`,
    detail: downstream.length ? `因此要重跑：${downstream.map((x) => LABEL[x]).join("、")}` : "接下来重新验收",
    createdAt: Date.now(),
  });
  return deps.manager.startRun(projectId, { type: "rerun", from: k }, visitor, { autoContinue: false });
}

/** 恢复到某个版本。不调用模型。 */
export function restoreVersion(repo: Repo, projectId: string, number: number): void {
  if (!repo.getProject(projectId)) fail(404, "NOT_FOUND", "这个项目不存在。");
  if (repo.activeRun(projectId)) fail(409, "CONFLICT", "有步骤正在进行，等它结束再恢复。");
  const v = repo.listVersions(projectId).find((x) => x.number === number);
  if (!v) fail(404, "NOT_FOUND", "没有这个版本。");
  repo.promoteArtifacts(projectId, [v.specId, v.testPlanId, v.designId, v.appId, v.testReportId].filter((id): id is string => !!id));
  repo.updateProject(projectId, { status: v.acceptedBy === "tests" ? "ready" : "attention" });
  repo.addDecision({
    id: randomUUID(),
    projectId,
    source: "user",
    title: `你恢复了版本 ${number}`,
    detail: v.acceptedBy === "tests" ? "这个版本是验收通过后发布的。" : "这个版本是在验收没有全部通过时接受的。",
    createdAt: Date.now(),
  });
}
