"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { EXAMPLES, useQuota, useRecentProjects } from "@/lib/client/examples";
import { useDetailLevel } from "@/lib/client/detailLevel";
import { Switch } from "./ui";

/**
 * 左侧栏：首页、示例、这个浏览器打开过的项目、今日剩余次数、档位开关。
 */
export function Shell({ children, current }: { children: ReactNode; current?: string }) {
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [level, setLevel] = useDetailLevel();
  const { mine } = useRecentProjects();
  const { quota, model } = useQuota();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "[" && e.ctrlKey) setCollapsed((c) => !c);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const w = collapsed ? "w-12" : "w-56";

  return (
    <div className="flex h-dvh overflow-hidden bg-bg text-text">
      <aside className={`${w} flex shrink-0 flex-col border-r border-border bg-surface transition-all`}>
        <div className={`flex h-12 items-center gap-2 px-2 ${collapsed ? "justify-center" : ""}`}>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-text"
          >
            ☰
          </button>
          {!collapsed && (
            <Link href="/" className="flex items-center gap-2 text-sm font-semibold">
              <span className="inline-block h-4 w-4 rotate-45 rounded-[3px] bg-accent" />
              明线
            </Link>
          )}
        </div>

        <nav className={`flex-1 overflow-y-auto px-2 py-2 text-sm ${collapsed ? "space-y-1" : "space-y-4"}`}>
          <Link href="/" className={`flex h-8 items-center rounded-lg px-2 text-muted hover:bg-raised hover:text-text ${current ? "" : "bg-raised text-text"} ${collapsed ? "justify-center" : ""}`} title="首页">
            首页
          </Link>

          {!collapsed && (
            <>
              <div>
                <div className="px-2 pb-1 text-xs text-faint">示例</div>
                {EXAMPLES.map((x) => (
                  <Link key={x.id} href={`/p/${x.id}`} className={`flex h-8 items-center rounded-lg px-2 text-muted hover:bg-raised hover:text-text ${current === x.id ? "bg-raised text-text" : ""}`}>
                    <span className="truncate">{x.title}</span>
                  </Link>
                ))}
              </div>
              <div>
                <div className="px-2 pb-1 text-xs text-faint">最近的项目</div>
                {mine.length === 0 && <div className="px-2 text-xs text-faint">还没有项目，从首页开始。</div>}
                {mine.map((p) => (
                  <button key={p.id} type="button" onClick={() => router.push(`/p/${p.id}`)} className={`flex h-8 w-full items-center rounded-lg px-2 text-left text-muted hover:bg-raised hover:text-text ${current === p.id ? "bg-raised text-text" : ""}`}>
                    <span className="truncate">{p.name}</span>
                    {p.status === "building" && <span className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
                  </button>
                ))}
              </div>
            </>
          )}
        </nav>

        <div className={`border-t border-border p-2 ${collapsed ? "" : "space-y-2"}`}>
          {!collapsed && (
            <div className="px-2 text-xs text-muted">
              {quota ? (quota.allowed ? `今天还能生成 ${quota.remainingDay} 次` : "今天的生成次数已用完") : ""}
              {!model && <span className="text-warn"> 模型未配置</span>}
            </div>
          )}
          <div className={collapsed ? "flex justify-center" : "px-2"}>
            <Switch checked={level === "pro"} onChange={(v) => setLevel(v ? "pro" : "simple")} label={collapsed ? undefined : level === "pro" ? "专业视图" : "简洁视图"} />
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-hidden">{children}</main>
    </div>
  );
}
