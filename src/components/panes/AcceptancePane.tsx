"use client";

import { useState } from "react";
import type { Artifact, TestPlan, TestReport } from "@/lib/types";

/** 验收页签：先定好的“怎样才算做完”、每次检查的结果、历史。专业档可以改计划。 */
export function AcceptancePane({
  plan,
  latestId,
  reports,
  level,
  pending,
  onSave,
}: {
  plan: TestPlan | null;
  latestId: string | null;
  reports: Artifact[];
  level: "simple" | "pro";
  pending: boolean;
  onSave: (plan: unknown) => Promise<void>;
}) {
  // 用户点开过某一条历史记录时记住它；来了新的检查结果就自动回到最新
  const [picked, setPicked] = useState<{ latest: string | null; id: string } | null>(null);
  const viewId = picked && picked.latest === latestId ? picked.id : null;
  const pick = (id: string) => setPicked({ latest: latestId, id });
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const shown = reports.find((r) => r.id === viewId) ?? reports.find((r) => r.id === latestId) ?? reports.at(-1) ?? null;
  const report = shown?.content as TestReport | undefined;
  const isLatest = shown ? shown.id === (reports.find((r) => r.id === latestId)?.id ?? reports.at(-1)?.id) : false;

  const save = async () => {
    setErr(null);
    try {
      const parsed = JSON.parse(text) as unknown;
      await onSave(parsed);
      setEditing(false);
    } catch (e) {
      setErr(e instanceof SyntaxError ? "这不是合法的 JSON，请检查一下。" : e instanceof Error ? e.message : "没有保存成功。");
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold">怎样才算做完</h2>
          {level === "pro" && plan && !editing && (
            <button type="button" onClick={() => { setText(JSON.stringify(plan, null, 2)); setErr(null); setEditing(true); }} className="text-xs text-accent-strong hover:underline">
              编辑验收计划
            </button>
          )}
        </div>
        {editing ? (
          <div className="space-y-2">
            <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} className="h-72 w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-5 outline-none focus:border-accent" />
            {err && <div className="text-xs text-bad">{err}</div>}
            <div className="flex items-center gap-2 text-xs text-muted">
              <button type="button" disabled={pending} onClick={() => void save()} className="h-8 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-40">
                保存并重跑代码
              </button>
              <span>改了计划之后，代码会按新标准重新生成，然后重新验收。</span>
              <button type="button" onClick={() => setEditing(false)} className="ml-auto hover:text-text">
                取消
              </button>
            </div>
          </div>
        ) : plan ? (
          <ol className="divide-y divide-border rounded-xl border border-border bg-surface">
            {plan.checks.map((c, i) => {
              const r = report?.checks.find((x) => x.id === c.id);
              return (
                <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                  <span className="w-5 shrink-0 text-right text-xs text-faint">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{c.title}</div>
                    {level === "pro" && <div className="mt-0.5 font-mono text-xs text-faint">{c.steps.length} 步操作 · {c.expect.length} 条断言{c.fresh ? " · 先重载" : ""}</div>}
                    {r && r.status !== "passed" && r.failure && (
                      <div className="mt-1 rounded-md bg-bad-soft px-2 py-1 text-xs text-bad">
                        {r.failure.message}
                        {r.failure.expected && (
                          <span className="text-muted">
                            {" "}
                            期望：{r.failure.expected}
                            {r.failure.actual ? `，实际：${r.failure.actual}` : ""}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {r && <span className={`shrink-0 text-sm ${r.status === "passed" ? "text-ok" : "text-bad"}`}>{r.status === "passed" ? "通过" : "未通过"}</span>}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="text-sm text-muted">测试员还没有写下验收标准。</div>
        )}
      </section>

      {reports.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">每次检查的记录</h2>
          <ol className="space-y-1">
            {[...reports].reverse().map((r) => {
              const rep = r.content as TestReport;
              const ok = rep.total > 0 && rep.passed === rep.total;
              return (
                <li key={r.id}>
                  <button type="button" onClick={() => pick(r.id)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-raised ${shown?.id === r.id ? "bg-raised" : ""}`}>
                    <span className={`shrink-0 ${ok ? "text-ok" : "text-bad"}`}>{ok ? "✓" : "✕"}</span>
                    <span className="text-muted">
                      第 {r.revision} 次：{rep.passed} / {rep.total} 通过
                    </span>
                    {r.summary && <span className="truncate text-xs text-faint">{r.summary}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
          {report && (report.runtimeErrors.length > 0 || !isLatest) && (
            <div className="mt-2 rounded-lg border border-border bg-surface p-3 text-xs text-muted">
              {!isLatest && <div>这是一次历史的检查结果。</div>}
              {report.runtimeErrors.length > 0 && (
                <div className="mt-1 text-bad">
                  页面运行时报告了 {report.runtimeErrors.length} 个错误：{report.runtimeErrors[0].message.slice(0, 200)}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
