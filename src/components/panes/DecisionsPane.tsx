"use client";

import type { Decision } from "@/lib/types";
import { RoleAvatar } from "@/components/ui";

const SOURCE: Record<Decision["source"], [string, string]> = {
  architect: ["架构师", "#7c6bff"],
  system: ["系统", "#9b9ba9"],
  user: ["你", "#34c77b"],
};

/** 决策页签（专业档）：谁在什么时候做了什么决定。 */
export function DecisionsPane({ decisions }: { decisions: Decision[] }) {
  if (!decisions.length) return <div className="text-sm text-muted">还没有记录到决定。</div>;
  return (
    <ol className="mx-auto max-w-3xl space-y-2">
      {decisions.map((d) => {
        const [who, color] = SOURCE[d.source];
        return (
          <li key={d.id} className="rounded-xl border border-border bg-surface p-3">
            <div className="flex items-center gap-2 text-xs" style={{ color }}>
              {d.source === "architect" ? <RoleAvatar role="architect" size={18} /> : <span className="inline-block h-[18px] w-[18px] rounded-full text-center leading-[18px] text-bg" style={{ background: color }}>{d.source === "user" ? "你" : "系"}</span>}
              <span className="font-medium">{who}</span>
              <span className="ml-auto text-faint">{new Date(d.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            <div className="mt-1.5 text-sm font-medium">{d.title}</div>
            {d.detail && <div className="mt-0.5 text-sm text-muted">{d.detail}</div>}
          </li>
        );
      })}
    </ol>
  );
}
