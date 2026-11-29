"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { Project } from "@/lib/types";
import { api, messageOf } from "@/lib/client/api";
import { useDetailLevel, useProHint } from "@/lib/client/detailLevel";
import { EXAMPLES, pokeQuota, useQuota, useRecentProjects } from "@/lib/client/examples";
import { Banner, Button, Spinner, Switch } from "@/components/ui";

/** 首页：一个大输入框、几个示例、最近的项目。 */
export function HomeView() {
  const router = useRouter();
  const [idea, setIdea] = useState("");
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { quota, model } = useQuota();
  const { mine } = useRecentProjects();
  const [hint, dismiss] = useProHint();
  const [, setLevel] = useDetailLevel();
  const box = useRef<HTMLTextAreaElement>(null);

  const blocked = quota && !quota.allowed ? quota.reason ?? "今天的生成次数已经用完。" : !model ? "还没有配置模型，暂时不能生成。" : null;

  const submit = async () => {
    const text = idea.trim();
    if (!text || busy || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const { project } = await api<{ project: Project }>("/api/projects", { method: "POST", json: { idea: text, autoContinue: auto }, timeoutMs: 60_000 });
      pokeQuota();
      router.push(`/p/${project.id}`);
    } catch (e) {
      setError(messageOf(e));
      pokeQuota();
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col items-center px-6 py-16">
        <h1 className="text-3xl font-semibold tracking-tight">你今天想造什么？</h1>
        <p className="mt-2 text-center text-sm text-muted">说出想法，一支 AI 团队帮你做出来：过程看得懂，每一步改得了，验收看得见。</p>

        <div className="mt-8 w-full rounded-2xl border border-border bg-surface p-3 shadow-xl shadow-black/20 focus-within:border-accent/60">
          <textarea
            ref={box}
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
            }}
            rows={3}
            placeholder="例如：做一个团队习惯打卡工具，可以添加习惯、每天打卡、统计连续天数……"
            className="w-full resize-none bg-transparent text-base outline-none placeholder:text-faint"
          />
          <div className="mt-2 flex items-center justify-between">
            <Switch checked={auto} onChange={setAuto} label="需求确认后自动继续（20 秒）" />
            <Button onClick={() => void submit()} disabled={!idea.trim() || busy || !!blocked}>
              {busy ? (
                <>
                  <Spinner /> 正在开始
                </>
              ) : (
                "开始"
              )}
            </Button>
          </div>
        </div>

        {blocked && (
          <Banner tone="bad" className="mt-3 w-full">
            {blocked} 已有的项目和示例仍然可以看。
          </Banner>
        )}
        {error && <Banner tone="bad" className="mt-3 w-full">{error}</Banner>}

        <div className="mt-10 w-full">
          <div className="mb-3 text-xs text-faint">试试这些</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {EXAMPLES.map((x) => (
              <div key={x.id} className="flex flex-col rounded-xl border border-border bg-surface p-4">
                <div className="text-sm font-medium">{x.title}</div>
                <div className="mt-1 flex-1 text-xs leading-5 text-muted">{x.oneLiner}</div>
                <div className="mt-3 flex gap-2">
                  <Link href={`/p/${x.id}`} className="inline-flex h-7 items-center rounded-lg border border-border px-2.5 text-xs hover:border-faint">
                    看成品
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setIdea(x.prompt);
                      box.current?.focus();
                    }}
                    className="inline-flex h-7 items-center rounded-lg px-2.5 text-xs text-accent-strong hover:bg-accent-soft"
                  >
                    现场生成
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {mine.length > 0 && (
          <div className="mt-10 w-full">
            <div className="mb-3 text-xs text-faint">最近的项目</div>
            <div className="divide-y divide-border rounded-xl border border-border bg-surface">
              {mine.map((p) => (
                <button key={p.id} type="button" onClick={() => router.push(`/p/${p.id}`)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raised">
                  <span className="truncate text-sm">{p.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted">{p.oneLiner}</span>
                  {p.status === "building" && <Spinner />}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {hint && (
        <div className="fixed inset-x-0 bottom-4 flex justify-center px-4">
          <div className="flex items-center gap-3 rounded-xl border border-border bg-raised px-4 py-3 text-sm shadow-xl shadow-black/30">
            <span>你是工程师？可以切到专业视图，看到每一步的产出物和原始指令。</span>
            <Button size="sm" onClick={() => setLevel("pro")}>
              切到专业视图
            </Button>
            <Button size="sm" variant="ghost" onClick={dismiss}>
              知道了
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
