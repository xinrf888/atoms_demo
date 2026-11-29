"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { SandboxController } from "@/lib/acceptance/controller";
import { api, messageOf } from "@/lib/client/api";
import { useDetailLevel } from "@/lib/client/detailLevel";
import { pokeQuota } from "@/lib/client/examples";
import { isRunActive } from "@/lib/client/present";
import { useProject, type ProjectDetailView } from "@/lib/client/useProject";
import type { AttentionChoice, StorageOp, TestJob, TestPlan } from "@/lib/types";
import { AcceptancePane } from "@/components/panes/AcceptancePane";
import { CodePane } from "@/components/panes/CodePane";
import { DecisionsPane } from "@/components/panes/DecisionsPane";
import { OverviewPane } from "@/components/panes/OverviewPane";
import { PreviewPane } from "@/components/panes/PreviewPane";
import { Banner, Button, Spinner, Switch, Tabs } from "@/components/ui";
import { ChatPanel } from "./ChatPanel";

type Tab = "preview" | "accept" | "code" | "decisions" | "overview";

const TAB_ITEMS = [
  { id: "preview", label: "预览" },
  { id: "accept", label: "验收" },
  { id: "code", label: "代码" },
  { id: "decisions", label: "决策" },
  { id: "overview", label: "概览" },
] as const;

/** 工作台：左边是过程和对话，右边是预览、验收、代码、决策、概览。 */
export function WorkspaceView({ id }: { id: string }) {
  const router = useRouter();
  const state = useProject(id);
  const { detail, run, codeDraft } = state;
  const [level] = useDetailLevel();
  const [tab, setTab] = useState<Tab>("preview");
  const [mobile, setMobile] = useState(false);
  const [runtimeErrors, setRuntimeErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [ops, setOps] = useState<StorageOp[]>([]);
  const [draft, setDraft] = useState("");
  const controllerRef = useRef<SandboxController | null>(null);
  const testingRef = useRef(false);

  const busy = isRunActive(run);
  const project = detail?.project;
  const seeded = project?.seeded ?? false;
  const items = (level === "pro" ? TAB_ITEMS : TAB_ITEMS.filter((t) => t.id !== "code" && t.id !== "decisions")) as { id: Tab; label: string }[];

  // 切回简洁档时，从只有专业档才有的页签退回预览
  const [seenLevel, setSeenLevel] = useState(level);
  if (seenLevel !== level) {
    setSeenLevel(level);
    if (level === "simple" && (tab === "code" || tab === "decisions")) setTab("preview");
  }

  // 应用写数据：攒 500 毫秒再一起同步到服务端；页面隐藏时立刻发出去（M6）
  useEffect(() => {
    if (!ops.length) return;
    const t = setTimeout(() => {
      const batch = ops;
      setOps([]);
      if (!seeded) api(`/api/projects/${id}/app-data`, { method: "POST", json: { ops: batch } }).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [ops, id, seeded]);
  useEffect(() => {
    const onHide = () => {
      if (!ops.length || seeded) return;
      api(`/api/projects/${id}/app-data`, { method: "POST", json: { ops } }).catch(() => {});
      setOps([]);
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && onHide());
    return () => window.removeEventListener("pagehide", onHide);
  }, [ops, id, seeded]);

  // 验收在这里的浏览器里执行：领取任务，在预览的沙箱里跑，回传结果。
  // 预览可能比运行状态晚一步才挂上，所以找不到控制器时稍后再试。
  const runId = run?.id;
  const status = run?.status;
  const previewDocument = detail?.previewDocument;
  const { load, setTesting } = state;
  useEffect(() => {
    if (status !== "awaiting_client" || !runId || testingRef.current) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = async () => {
      const controller = controllerRef.current;
      if (!controller) {
        if (!stopped) timer = setTimeout(() => void start(), 400);
        return;
      }
      let job: TestJob;
      try {
        ({ job } = await api<{ job: TestJob }>(`/api/runs/${runId}/test-job`));
      } catch (e) {
        setNotice(`验收没有开始：${messageOf(e)}`);
        return;
      }
      // 取任务的过程中预览可能被重建（开发模式会重复挂载）：以当时的控制器为准，不对就重来
      if (stopped) return;
      if (controllerRef.current !== controller) {
        timer = setTimeout(() => void start(), 100);
        return;
      }
      testingRef.current = true;
      setNotice(null);
      try {
        setTesting({ checks: job.checks.map((x) => ({ id: x.id, title: x.title, status: "pending" })) });
        setTab("preview");
        setMobile(false);
        await controller.load(job.document);
        const report = await controller.runPlan(job.checks, (checkId, s) => {
          setTesting((t) => (t ? { checks: t.checks.map((x) => (x.id === checkId ? { ...x, status: s } : x)) } : t));
          api(`/api/runs/${runId}/test-progress`, { method: "POST", json: { checkId, status: s } }).catch(() => {});
        });
        await api(`/api/runs/${runId}/test-result`, { method: "POST", json: { token: job.token, report } });
      } catch (e) {
        const msg = messageOf(e);
        if (!/已经被提交|没有等待执行/.test(msg)) setNotice(`验收没有跑完：${msg}`);
      } finally {
        setTesting(null);
        const d = await load();
        pokeQuota();
        // 回到正常的预览
        const live = controllerRef.current;
        if (d?.previewDocument && live) live.load(d.previewDocument).catch(() => {});
        setTimeout(() => {
          testingRef.current = false;
        }, 1500);
      }
    };
    void start();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [status, runId, load, setTesting, previewDocument]);

  const act = async (fn: () => Promise<unknown>) => {
    setPending(true);
    setNotice(null);
    try {
      await fn();
      pokeQuota();
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setPending(false);
    }
  };

  const gate = (a: "confirm" | "revise", feedback?: string) =>
    act(async () => {
      await api(`/api/runs/${runId}/gate`, { method: "POST", json: a === "revise" ? { action: "revise", feedback } : { action: "confirm" } });
      state.refresh();
    });
  const attention = (choice: AttentionChoice) =>
    act(async () => {
      await api(`/api/runs/${runId}/attention`, { method: "POST", json: { choice } });
      state.refresh();
    });
  const retry = () =>
    act(async () => {
      await api(`/api/runs/${runId}/retry`, { method: "POST" });
      state.refresh();
    });
  const change = (request: string) =>
    act(async () => {
      await api(`/api/projects/${id}/changes`, { method: "POST", json: { request } });
      state.refresh();
    });
  const saveArtifact = (kind: "spec" | "test_plan" | "app_source", body: unknown) =>
    act(async () => {
      await api(`/api/projects/${id}/artifacts/${kind}`, { method: "PATCH", json: body });
      state.refresh();
      if (kind === "app_source" || kind === "test_plan") setTab("preview");
    });
  const restore = (n: number) =>
    act(async () => {
      await api(`/api/projects/${id}/versions/${n}`, { method: "POST" });
      state.refresh();
    });
  const duplicate = () =>
    act(async () => {
      const d = await api<ProjectDetailView>(`/api/projects/${id}/duplicate`, { method: "POST" });
      router.push(`/p/${d.project.id}`);
    });
  const rename = (name: string, oneLiner: string) => act(() => api(`/api/projects/${id}`, { method: "PATCH", json: { name, oneLiner } }));

  const send = () => {
    const text = draft.trim();
    if (!text || busy || pending || seeded) return;
    setDraft("");
    setTab("preview");
    void change(text);
  };

  const testing = state.testing;
  const overlay = testing ? (
    <div className="w-64 rounded-xl border border-accent/50 bg-surface p-3 shadow-xl shadow-black/40">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Spinner /> 正在验收 {testing.checks.filter((c) => c.status === "passed").length} / {testing.checks.length}
      </div>
      <ul className="max-h-64 space-y-1 overflow-hidden">
        {testing.checks.map((c) => (
          <li key={c.id} className="flex items-start gap-2 text-xs">
            <span className={`w-3 shrink-0 ${c.status === "passed" ? "text-ok" : c.status === "failed" || c.status === "error" ? "text-bad" : c.status === "running" ? "text-accent-strong" : "text-faint"}`}>
              {c.status === "passed" ? "✓" : c.status === "failed" || c.status === "error" ? "✕" : c.status === "running" ? "●" : "○"}
            </span>
            <span className={c.status === "running" ? "text-text" : "text-muted"}>{c.title}</span>
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  const codeStage = run?.stages.find((s) => (s.kind === "code" || s.kind === "fix") && s.status === "running");
  const head = run?.status;
  // 关卡上项目还没正式改名，先用需求里的名字
  const gateSpec = detail?.current.spec?.content as { name?: string } | undefined;
  const title = project?.name === "新项目" && gateSpec?.name ? gateSpec.name : project?.name;
  const versionCount = detail?.versions.length ?? 0;

  // 过程有更新时自动滚到底部（用户自己往上翻的时候就不再跟着滚）
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const tick = `${run?.status}|${run?.stages.map((s) => s.status).join()}|${versionCount}|${state.testing?.checks.map((c) => c.status).join()}`;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [tick]);

  if (state.error && !detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <Banner tone="bad">{state.error}</Banner>
        <Button variant="ghost" onClick={() => router.push("/")}>
          回首页
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <section className="flex w-[400px] shrink-0 flex-col border-r border-border">
        <header className="flex min-h-12 items-center gap-2 border-b border-border px-4 py-2">
          <h1 className="truncate text-sm font-semibold">{title ?? "加载中…"}</h1>
          {seeded && <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-xs text-muted">示例</span>}
          <span className="ml-auto shrink-0 text-xs text-faint">{versionCount > 0 ? `版本 ${versionCount}` : ""}</span>
        </header>

        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        >
          {detail && (
            <ChatPanel
              run={run}
              detail={detail}
              level={level}
              pending={pending || (busy && head !== "awaiting_gate" && head !== "awaiting_attention")}
              onGate={(a, f) => void gate(a, f)}
              onAttention={(c) => void attention(c)}
              onRetry={() => void retry()}
              onPreview={() => setTab("preview")}
              onRestorePrevious={() => {
                const n = (detail?.versions.length ?? 0) - 1;
                if (n >= 1) void restore(n);
              }}
              canRestore={(detail?.versions.length ?? 0) >= 2 && !seeded}
            />
          )}
        </div>

        <div className="border-t border-border p-3">
          <div className="rounded-xl border border-border bg-raised/40 p-2 focus-within:border-accent">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={2}
              disabled={seeded}
              placeholder={seeded ? "示例项目只读。想修改请先复制一份。" : busy ? "等当前步骤完成后就可以继续说…" : "想改点什么？直接说，比如：加一个统计"}
              className="w-full resize-none bg-transparent text-sm outline-none placeholder:text-faint disabled:cursor-not-allowed"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-faint">{seeded ? <button type="button" className="text-accent-strong hover:underline" onClick={() => void duplicate()}>复制一份</button> : "回车发送"}</span>
              <Button size="sm" onClick={send} disabled={seeded || busy || pending || !draft.trim()}>
                发送
              </Button>
            </div>
          </div>
        </div>
      </section>

      <section className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 items-center gap-3 border-b border-border px-3 py-2">
          <Tabs value={tab} onChange={setTab} items={items} />
          {tab === "preview" && (
            <span className="ml-auto">
              <Switch checked={mobile} onChange={setMobile} label="手机宽度" />
            </span>
          )}
          {tab === "preview" && runtimeErrors.length > 0 && <span className="ml-2 text-xs text-bad">页面报错 {runtimeErrors.length} 个</span>}
          {tab === "code" && !seeded && (
            <a href={`/api/projects/${id}/download`} className="ml-auto text-xs text-accent-strong hover:underline">
              下载 HTML
            </a>
          )}
        </header>
        {notice && (
          <div className="px-3 pt-2">
            <Banner tone="bad" className="flex items-center justify-between gap-3">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="shrink-0 text-xs hover:underline">
                关闭
              </button>
            </Banner>
          </div>
        )}
        <div className="relative min-h-0 flex-1 overflow-hidden p-3">
          <div className={tab === "preview" ? "h-full" : "h-full"}>
            <PreviewPane
              document={detail?.previewDocument ?? null}
              seed={project?.appData ?? {}}
              onStorageOp={(op) => setOps((list) => [...list, op])}
              onError={(m) => setRuntimeErrors((list) => (list.includes(m) ? list : [...list, m].slice(-5)))}
              controllerRef={controllerRef}
              mobile={mobile}
              overlay={overlay}
              stale={detail?.appStale ?? false}
              hidden={tab !== "preview"}
            />
          </div>
          {tab !== "preview" && detail && (
            <div className="absolute inset-0 overflow-y-auto bg-bg p-6">
              {tab === "accept" && (
                <AcceptancePane
                  plan={detail.current.test_plan?.content as TestPlan | null}
                  latestId={detail.current.test_report?.id ?? null}
                  reports={detail.reports}
                  level={level}
                  pending={pending || busy}
                  onSave={(plan) => saveArtifact("test_plan", plan)}
                />
              )}
              {tab === "code" && (
                <CodePane
                  html={detail.codeHtml}
                  draft={codeDraft}
                  streaming={!!codeStage}
                  pending={pending || busy}
                  readOnly={seeded}
                  onSave={(html) => saveArtifact("app_source", { html })}
                />
              )}
              {tab === "decisions" && <DecisionsPane decisions={detail.decisions} />}
              {tab === "overview" && (
                <OverviewPane
                  detail={detail}
                  level={level}
                  pending={pending || busy}
                  onRename={rename}
                  onRestore={restore}
                  onDuplicate={duplicate}
                  onEditSpec={(specJson) => saveArtifact("spec", specJson)}
                />
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
