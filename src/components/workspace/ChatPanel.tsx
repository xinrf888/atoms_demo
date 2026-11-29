"use client";

import { useEffect, useState } from "react";
import type { Artifact, ArtifactKind, AttentionChoice, Run, Spec, TestPlan, TestReport } from "@/lib/types";
import { ROLE_OF } from "@/lib/types";
import type { ProjectDetailView } from "@/lib/client/useProject";
import { ROLE_NAME, STAGE_NAME } from "@/lib/types";
import { headline, progressOf, stageLine, type LineState } from "@/lib/client/present";
import { Banner, Button, Card, RoleAvatar, Spinner, StatusDot } from "@/components/ui";

export const ARTIFACT_OF: Record<string, ArtifactKind> = {
  spec: "spec",
  test_plan: "test_plan",
  design: "design",
  code: "app_source",
  fix: "app_source",
  test_run: "test_report",
};

export function useCountdown(deadline: number | null | undefined): number | null {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 250);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [deadline]);
  return deadline && now > 0 ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
}

export function CheckList({ report }: { report: TestReport | null }) {
  if (!report) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {report.checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2 text-xs">
          <span className={`mt-0.5 ${c.status === "passed" ? "text-ok" : "text-bad"}`}>{c.status === "passed" ? "✓" : "✕"}</span>
          <span className={c.status === "passed" ? "text-muted" : "text-text"}>
            {c.title}
            {c.failure?.message && c.status !== "passed" && <span className="text-bad">：{c.failure.message}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 某个阶段对应的产出物（只在还拿得到的时候） */
export function artifactOf(detail: ProjectDetailView | null, stageId: string | null, kind: ArtifactKind): Artifact | null {
  if (!detail || !stageId) return null;
  const pools: Artifact[] = [...Object.values(detail.current), ...detail.reports];
  return pools.find((a) => a && a.id === stageId && a.kind === kind) ?? null;
}

const KIND_OF_STAGE: Record<string, ArtifactKind> = ARTIFACT_OF;

/** 关卡上等着确认时，需求其实已经整理完了，不要再显示“正在理解” */
function displayLine(run: Run, s: Run["stages"][number]): { who: string; text: string; state: LineState } {
  if (run.status === "awaiting_gate" && s.kind === "spec" && s.status === "running") {
    return { who: ROLE_NAME.pm, text: "需求整理好了，请你确认", state: "done" };
  }
  return stageLine(s);
}

function ProStage({ detail, run }: { detail: ProjectDetailView | null; run: Run }) {
  const [open, setOpen] = useState<string | null>(null);
  const [raw, setRaw] = useState<string | null>(null);
  return (
    <ol className="space-y-1.5">
      {run.stages
        .filter((s) => s.status !== "pending")
        .map((s, i) => {
          const line = displayLine(run, s);
          const art = artifactOf(detail, s.artifactId, KIND_OF_STAGE[s.kind]);
          const ms = s.startedAt && s.endedAt ? s.endedAt - s.startedAt : null;
          const tokens = s.usage ? s.usage.inputTokens + s.usage.outputTokens : null;
          const id = `${s.id}`;
          return (
            <li key={id} className="rounded-lg border border-border/60 bg-raised/40 p-2.5">
              <div className="flex items-start gap-2.5">
                <RoleAvatar role={ROLE_OF[s.kind]} size={22} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="font-medium">{STAGE_NAME[s.kind]}</span>
                    <span className="text-xs text-faint">
                      {ROLE_NAME[ROLE_OF[s.kind]]} · 第 {i + 1} 步{ms ? ` · ${(ms / 1000).toFixed(1)} 秒` : ""}
                      {tokens ? ` · ${tokens.toLocaleString()} token` : ""}
                    </span>
                    <span className="ml-auto flex items-center gap-2">
                      {art && (
                        <button type="button" onClick={() => setOpen(open === id ? null : id)} className="text-xs text-accent-strong hover:underline">
                          {open === id ? "收起" : "查看"}
                        </button>
                      )}
                      <StatusDot state={line.state} />
                    </span>
                  </div>
                  <div className={`mt-0.5 text-sm ${line.state === "error" ? "text-bad" : "text-muted"}`}>{line.text}</div>
                  {s.kind === "test_run" && art && <CheckList report={art.content as TestReport} />}
                </div>
              </div>
              {open === id && art && (
                <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
                  {s.kind !== "test_run" && (
                    <pre className="max-h-64 overflow-auto rounded-md bg-bg p-2 font-mono text-xs leading-5 text-muted">
                      {s.kind === "code" || s.kind === "fix"
                        ? (art.content as { bodyHtml: string }).bodyHtml.slice(0, 3000)
                        : JSON.stringify(art.content, null, 2)}
                    </pre>
                  )}
                  {art.prompt && (
                    <div>
                      <button type="button" onClick={() => setRaw(raw === id ? null : id)} className="text-xs text-faint hover:text-text">
                        {raw === id ? "收起原始指令" : "查看发给智能体的原始指令"}
                      </button>
                      {raw === id && (
                        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-bg p-2 font-mono text-xs leading-5 text-muted">
                          {`【系统指令】\n${art.prompt.system}\n\n【本次指令】\n${art.prompt.prompt}`}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
    </ol>
  );
}

function SimpleStages({ detail, run }: { detail: ProjectDetailView | null; run: Run }) {
  // FR-04：代码生成之前，先把"怎样才算做完"讲给用户听
  const planStage = run.stages.find((s) => s.kind === "test_plan");
  const plan = planStage?.status === "done" && detail ? (detail.current.test_plan?.content as TestPlan | undefined) : null;
  return (
    <ol className="space-y-3">
      {run.stages
        .filter((s) => s.status !== "pending")
        .map((s) => {
          const line = displayLine(run, s);
          const report = s.kind === "test_run" ? artifactOf(detail, s.artifactId, "test_report") : null;
          return (
            <li key={s.id} className="flex items-start gap-2.5">
              <RoleAvatar role={ROLE_OF[s.kind]} />
              <div className="min-w-0 flex-1 pt-0.5">
                <div className={`text-sm leading-6 ${line.state === "error" ? "text-bad" : ""}`}>
                  <span className="font-medium">{line.who}</span>
                  <span className="text-muted"> · {line.text}</span>
                </div>
                {report && <CheckList report={report.content as TestReport} />}
              </div>
              <StatusDot state={line.state} />
            </li>
          );
        })}
      {plan && (
        <li className="flex items-start gap-2.5">
          <RoleAvatar role="qa" />
          <div className="min-w-0 flex-1 pt-0.5">
            <div className="text-sm leading-6">
              <span className="font-medium">测试员</span>
              <span className="text-muted"> · 完成后会自动检查这 {plan.checks.length} 项：</span>
            </div>
            <ol className="mt-1 space-y-0.5 pl-1">
              {plan.checks.map((c) => (
                <li key={c.id} className="text-xs text-muted">
                  ○ {c.title}
                </li>
              ))}
            </ol>
          </div>
        </li>
      )}
    </ol>
  );
}

function GateCard({ spec, deadline, pending, onGate }: { spec: Spec | null | undefined; deadline: number | null | undefined; pending: boolean; onGate: (a: "confirm" | "revise", feedback?: string) => void }) {
  const [revise, setRevise] = useState(false);
  const [text, setText] = useState("");
  const left = useCountdown(deadline);
  return (
    <Card className="space-y-3 border-accent/50 p-4">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold">我打算这样做，请你确认</div>
        {left !== null && <span className="text-xs text-muted">{left} 秒后自动开始</span>}
      </div>
      {spec ? (
        <>
          <div>
            <div className="text-base font-medium">{spec.name}</div>
            <div className="text-sm text-muted">{spec.oneLiner}</div>
          </div>
          <dl className="space-y-2 text-sm">
            {spec.audience && (
              <div className="flex gap-2">
                <dt className="w-20 shrink-0 text-faint">给谁用</dt>
                <dd>{spec.audience}</dd>
              </div>
            )}
            <div className="flex gap-2">
              <dt className="w-20 shrink-0 text-faint">核心功能</dt>
              <dd>
                <ol className="list-decimal space-y-1 pl-4">
                  {spec.features.map((f) => (
                    <li key={f.id}>
                      <span className="font-medium">{f.title}</span>
                      <span className="text-muted">：{f.description}</span>
                      <div className="text-xs text-faint">怎样算做到：{f.criterion}</div>
                    </li>
                  ))}
                </ol>
              </dd>
            </div>
            {spec.outOfScope.length > 0 && (
              <div className="flex gap-2">
                <dt className="w-20 shrink-0 text-faint">不做什么</dt>
                <dd className="text-muted">{spec.outOfScope.join("、")}</dd>
              </div>
            )}
            {spec.data.length > 0 && (
              <div className="flex gap-2">
                <dt className="w-20 shrink-0 text-faint">会记住</dt>
                <dd className="text-muted">{spec.data.join("、")}</dd>
              </div>
            )}
          </dl>
        </>
      ) : (
        <SpinnerLine>正在整理需求…</SpinnerLine>
      )}
      {!revise ? (
        <div className="flex gap-2">
          <Button onClick={() => onGate("confirm")} disabled={pending}>
            就这样做
          </Button>
          <Button variant="ghost" onClick={() => setRevise(true)}>
            改一下
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="想改哪里？比如：加一个统计，或者去掉登录" className="w-full resize-none rounded-lg border border-border bg-bg p-2 text-sm outline-none focus:border-accent" />
          <div className="flex gap-2">
            <Button onClick={() => onGate("revise", text.trim())} disabled={pending || !text.trim()}>
              按这个改
            </Button>
            <Button variant="ghost" onClick={() => setRevise(false)}>
              返回
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function SpinnerLine({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <Spinner />
      {children}
    </span>
  );
}

export interface ChatProps {
  run: Run | null;
  detail: ProjectDetailView | null;
  level: "simple" | "pro";
  pending: boolean;
  onGate: (a: "confirm" | "revise", feedback?: string) => void;
  onAttention: (c: AttentionChoice) => void;
  onRetry: () => void;
  onPreview: () => void;
  /** FR-05 的第三个选择：恢复到上一个版本 */
  onRestorePrevious: () => void;
  canRestore: boolean;
}

export function ChatPanel({ run, detail, level, pending, onGate, onAttention, onRetry, onPreview, onRestorePrevious, canRestore }: ChatProps) {
  const head = headline(run);
  const progress = progressOf(run);
  const status = run?.status;
  const latestReport = detail?.reports.at(-1)?.content as TestReport | undefined;
  const failing = latestReport?.checks.filter((c) => c.status !== "passed") ?? [];
  const spec = detail?.current.spec?.content as Spec | undefined;
  const request = run?.entry.type === "build" ? run.entry.idea : run?.entry.type === "change" ? run.entry.request : null;
  const version = detail?.versions.at(-1);

  return (
    <div className="space-y-4">
      {request && <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent px-3.5 py-2 text-sm leading-6">{request}</div></div>}

      {run && (
        <>
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="inline-flex items-center gap-2">
              {(status === "queued" || status === "running") && <Spinner />}
              <span className={head?.tone === "bad" ? "text-bad" : head?.tone === "ask" ? "text-warn" : ""}>{head?.text}</span>
            </span>
            {progress && status !== "completed" && <span>{Math.min(progress.done, progress.total)} / {progress.total}</span>}
          </div>
          {progress && status !== "completed" && (
            <div className="h-1 overflow-hidden rounded-full bg-border">
              <div className="h-full bg-accent transition-all" style={{ width: `${(Math.min(progress.done, progress.total) / progress.total) * 100}%` }} />
            </div>
          )}
          {level === "pro" ? <ProStage detail={detail} run={run} /> : <SimpleStages detail={detail} run={run} />}
        </>
      )}

      {status === "awaiting_gate" && <GateCard spec={spec} deadline={run?.gateDeadline} pending={pending} onGate={onGate} />}

      {status === "awaiting_attention" && (
        <Card className="space-y-3 border-warn/50 p-4">
          <div className="text-sm font-semibold">有两轮修改后还是没全过，需要你决定</div>
          {failing.length > 0 && (
            <ul className="space-y-0.5 text-sm">
              {failing.map((c) => (
                <li key={c.id} className="text-bad">
                  ✕ {c.title}
                  {c.failure?.message && <span className="text-muted">：{c.failure.message}</span>}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onAttention("fix_again")} disabled={pending}>
              再修一轮
            </Button>
            <Button variant="ghost" onClick={() => onAttention("accept")} disabled={pending}>
              接受当前版本
            </Button>
            {canRestore && (
              <Button variant="ghost" onClick={onRestorePrevious}>
                恢复上一版本
              </Button>
            )}
          </div>
        </Card>
      )}

      {(status === "failed" || status === "interrupted") && (
        <div className="space-y-2">
          <Banner tone="bad">{run?.error?.message ?? "有一步没有成功。"}</Banner>
          <Button onClick={onRetry} disabled={pending}>
            重试
          </Button>
        </div>
      )}

      {status === "completed" && version && (
        <Card className="space-y-3 border-ok/40 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="text-ok">✓</span> 版本 {version.number} 已发布
          </div>
          <div className="text-sm text-muted">
            {latestReport ? `${latestReport.passed} 项检查通过，${latestReport.total - latestReport.passed} 项没有通过。` : ""}
            {version.acceptedBy === "user" && " 这个版本没有全部通过验收，是你接受后发布的。"}
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={onPreview}>
              在预览里试试
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

export type { LineState };
