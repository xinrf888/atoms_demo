"use client";

import { useCallback, useEffect, useState } from "react";
import type { Artifact, ArtifactKind, Decision, Project, Run, Version } from "@/lib/types";
import { api, messageOf } from "./api";
import { isRunActive } from "./present";
import { rememberProject } from "./examples";

/** 工作台一打开就拿到的东西，和接口 GET /api/projects/:id 的返回一致 */
export interface ProjectDetailView {
  project: Project;
  current: Partial<Record<ArtifactKind, Artifact>>;
  appStale: boolean;
  previewDocument: string | null;
  codeHtml: string | null;
  run: Run | null;
  versions: Version[];
  decisions: Decision[];
  reports: Artifact[];
}

export interface TestingState {
  checks: { id: string; title: string; status: string }[];
}

/**
 * 一个项目的全部客户端状态：快照、实时的运行、正在生成的代码、验收进度。
 * 实时靠事件流；事件只当"该刷新了"的信号，状态永远从快照取，所以断了也不会错乱。
 */
export function useProject(id: string) {
  const [detail, setDetail] = useState<ProjectDetailView | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeDraft, setCodeDraft] = useState<string | null>(null);
  const [testing, setTesting] = useState<TestingState | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<ProjectDetailView>(`/api/projects/${id}`);
      setDetail(d);
      setRun(d.run);
      setError(null);
      return d;
    } catch (e) {
      setError(messageOf(e));
      return null;
    }
  }, [id]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    rememberProject(id);
    return () => clearTimeout(t);
  }, [load, id]);

  const runId = run?.id;
  const active = isRunActive(run);

  // 新的一次运行开始时，清掉上一次实时生成的代码
  const [draftRun, setDraftRun] = useState<string | undefined>(undefined);
  if (draftRun !== runId) {
    setDraftRun(runId);
    setCodeDraft(null);
  }

  useEffect(() => {
    if (!runId || !active) return;
    let alive = true;
    let buffer = "";
    const flush = () => {
      if (!buffer) return;
      const b = buffer;
      buffer = "";
      setCodeDraft((d) => (d ?? "") + b);
    };
    const flushTimer = setInterval(flush, 150);
    const light = () =>
      api<{ run: Run }>(`/api/runs/${runId}`)
        .then((r) => {
          if (alive) setRun(r.run);
        })
        .catch(() => {});
    let es: EventSource | null = null;
    try {
      es = new EventSource(`/api/runs/${runId}/events`);
      es.onmessage = (m) => {
        let ev: { type?: string; chunk?: string; checkId?: string; status?: string };
        try {
          ev = JSON.parse(m.data);
        } catch {
          return;
        }
        if (ev.type === "stage.delta") buffer += ev.chunk ?? "";
        else if (ev.type === "test.progress")
          setTesting((t) => t && { checks: t.checks.map((c) => (c.id === ev.checkId ? { ...c, status: ev.status ?? c.status } : c)) });
        else if (ev.type && ev.type !== "hello") {
          light();
          if (/completed|failed|gate\.|run\.|attention/.test(ev.type)) load();
        }
      };
    } catch {
      // 个别环境不支持事件流，下面还有轮询兜底
    }
    const poll = setInterval(light, 4000);
    return () => {
      alive = false;
      es?.close();
      clearInterval(poll);
      clearInterval(flushTimer);
    };
  }, [runId, active, load]);

  /** 验收结束、修改保存之后调一下：重新取快照 */
  const refresh = useCallback(() => {
    load();
  }, [load]);

  return { detail, run, setRun, error, codeDraft, setCodeDraft, testing, setTesting, load, refresh };
}
