"use client";

import { useState } from "react";
import type { Spec, Version } from "@/lib/types";
import type { ProjectDetailView } from "@/lib/client/useProject";
import { Banner, Button } from "@/components/ui";

function timeOf(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 概览页签：这是什么、做了哪些功能、有哪些版本。 */
export function OverviewPane({
  detail,
  level,
  pending,
  onRename,
  onRestore,
  onDuplicate,
  onEditSpec,
}: {
  detail: ProjectDetailView;
  level: "simple" | "pro";
  pending: boolean;
  onRename: (name: string, oneLiner: string) => Promise<void>;
  onRestore: (n: number) => Promise<void>;
  onDuplicate: () => Promise<void>;
  onEditSpec: (spec: unknown) => Promise<void>;
}) {
  const { project, current, versions } = detail;
  const spec = current.spec?.content as Spec | undefined;
  const [name, setName] = useState(project.name);
  const [oneLiner, setOneLiner] = useState(project.oneLiner);
  const [editingSpec, setEditingSpec] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  // 名称在别处被改了（比如需求重做之后），输入框跟着变
  const [seen, setSeen] = useState(project);
  if (seen.name !== project.name || seen.oneLiner !== project.oneLiner) {
    setSeen(project);
    setName(project.name);
    setOneLiner(project.oneLiner);
  }

  const latest = versions.at(-1)?.number;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {project.seeded && (
        <Banner tone="info" className="flex items-center justify-between gap-3">
          <span>这是示例项目，只读。想改的话先复制一份，副本可以随便改。</span>
          <Button size="sm" onClick={() => void onDuplicate()} disabled={pending}>
            复制一份
          </Button>
        </Banner>
      )}

      <section className="space-y-3">
        <input value={name} readOnly={project.seeded} onChange={(e) => setName(e.target.value)} className="w-full bg-transparent text-2xl font-semibold outline-none" />
        <input value={oneLiner} readOnly={project.seeded} onChange={(e) => setOneLiner(e.target.value)} placeholder="一句话介绍这个应用" className="w-full bg-transparent text-sm text-muted outline-none" />
        {!project.seeded && (name !== project.name || oneLiner !== project.oneLiner) && (
          <Button size="sm" onClick={() => void onRename(name.trim() || project.name, oneLiner.trim())} disabled={pending}>
            保存名称
          </Button>
        )}
      </section>

      {spec && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">做了哪些功能</h2>
            {level === "pro" && !project.seeded && !editingSpec && (
              <button type="button" onClick={() => { setText(JSON.stringify(spec, null, 2)); setErr(null); setEditingSpec(true); }} className="text-xs text-accent-strong hover:underline">
                编辑需求
              </button>
            )}
          </div>
          {editingSpec ? (
            <div className="space-y-2">
              <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} className="h-72 w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-5 outline-none focus:border-accent" />
              {err && <div className="text-xs text-bad">{err}</div>}
              <div className="flex items-center gap-2 text-xs text-muted">
                <button
                  type="button"
                  disabled={pending}
                  onClick={async () => {
                    setErr(null);
                    try {
                      await onEditSpec(JSON.parse(text) as unknown);
                      setEditingSpec(false);
                    } catch (e) {
                      setErr(e instanceof SyntaxError ? "这不是合法的 JSON。" : e instanceof Error ? e.message : "没有保存成功。");
                    }
                  }}
                  className="h-8 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-40"
                >
                  保存并重跑
                </button>
                <span>改了需求，验收计划、设计、代码都会按新需求重做。</span>
                <button type="button" onClick={() => setEditingSpec(false)} className="ml-auto hover:text-text">
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-surface p-4">
              <ol className="space-y-2.5">
                {spec.features.map((f) => (
                  <li key={f.id}>
                    <div className="text-sm font-medium">{f.title}</div>
                    <div className="text-sm text-muted">{f.description}</div>
                    <div className="text-xs text-faint">怎样算做到：{f.criterion}</div>
                  </li>
                ))}
              </ol>
              {spec.outOfScope.length > 0 && <div className="mt-3 text-xs text-faint">这次不做：{spec.outOfScope.join("、")}</div>}
            </div>
          )}
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold">版本</h2>
        {versions.length === 0 ? (
          <div className="text-sm text-muted">第一个版本发布后会出现在这里。</div>
        ) : (
          <ol className="space-y-1">
            {[...versions].reverse().map((v: Version) => (
              <li key={v.id} className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-raised">
                <span className="font-medium">版本 {v.number}</span>
                <span className="text-xs text-faint">{timeOf(v.createdAt)}</span>
                <span className={`text-xs ${v.acceptedBy === "tests" ? "text-ok" : "text-warn"}`}>{v.acceptedBy === "tests" ? "验收通过" : "验收未全过，你接受了"}</span>
                {v.number !== latest && (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void onRestore(v.number)} disabled={pending || project.seeded}>
                    恢复
                  </Button>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
