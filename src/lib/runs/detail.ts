import type { Repo } from "@/lib/db/repo";
import { buildPreviewDocument } from "@/lib/artifacts/document";
import { sourceDocument } from "@/lib/artifacts/html";
import { fail } from "@/lib/server/http";
import type { AppSource, Artifact, ArtifactKind, Decision, Project, Run, Version } from "@/lib/types";

/** 工作台一打开就需要的东西，一次给全。之后的变化靠快照重取加实时事件。 */
export interface ProjectDetail {
  project: Project;
  current: Partial<Record<ArtifactKind, Artifact>>;
  /** 代码被作废、还没重跑出来时，预览里显示的是上一版 */
  appStale: boolean;
  previewDocument: string | null;
  /** 给人看的代码：干净的完整 HTML，代码页签的编辑器用它 */
  codeHtml: string | null;
  run: Run | null;
  versions: Version[];
  decisions: Decision[];
  reports: Artifact[];
}

export function projectDetail(repo: Repo, id: string): ProjectDetail {
  const project = repo.getProject(id);
  if (!project) fail(404, "NOT_FOUND", "这个项目不存在。");
  const current = repo.currentArtifacts(id);
  const currentApp = current.app_source;
  // 预览尽量不断：没有现行代码时（比如改了需求之后正在重跑）先显示上一版
  const shownApp = currentApp ?? repo.listArtifacts(id, "app_source").at(-1);
  return {
    project,
    current,
    appStale: !currentApp && !!shownApp,
    previewDocument: shownApp ? buildPreviewDocument(shownApp.content as AppSource, project.appData) : null,
    codeHtml: shownApp ? sourceDocument(shownApp.content as AppSource) : null,
    run: repo.activeRun(id) ?? repo.latestRun(id),
    versions: repo.listVersions(id),
    decisions: repo.listDecisions(id),
    reports: repo.listArtifacts(id, "test_report"),
  };
}
