"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

/** 首页的示例想法。编号是固定的：示例项目导入时就用这几个编号。 */
export const EXAMPLES = [
  {
    id: "seed-todo",
    title: "待办清单",
    oneLiner: "添加、勾选、删除，关掉再开数据还在",
    prompt: "做一个待办清单应用：可以添加任务、勾选完成、删除任务，按进行中和已完成分组，数据保存在本地。界面简洁美观。",
  },
  {
    id: "seed-habit",
    title: "习惯打卡",
    oneLiner: "每天打卡，看到每个习惯连续了多少天",
    prompt: "做一个习惯打卡工具：可以添加习惯、每天打卡、看到每个习惯连续打卡了多少天，数据保存在本地。",
  },
  {
    id: "seed-pomodoro",
    title: "番茄钟",
    oneLiner: "25 分钟专注、5 分钟休息，记录今天完成了几个",
    prompt: "做一个番茄钟：25 分钟专注、5 分钟休息，可以开始、暂停、重置，显示今天完成了几个番茄，数据保存在本地。",
  },
] as const;

export interface ProjectSummary {
  id: string;
  name: string;
  oneLiner: string;
  status: "building" | "ready" | "attention" | "failed";
  seeded: boolean;
  updatedAt: number;
  hasApp: boolean;
}

const RECENT_KEY = "openline.recent";
const EVENT = "openline:recent";

function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}

/** "最近的项目"是浏览器本地的：只记下这个浏览器打开过的项目编号（ADR-0008） */
export function rememberProject(id: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 20)));
  } catch {
    // 忽略
  }
  window.dispatchEvent(new Event(EVENT));
}

export function useRecentProjects(): { mine: ProjectSummary[] } {
  const [mine, setMine] = useState<ProjectSummary[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => {
      const ids = readRecent().filter((x) => !EXAMPLES.some((e) => e.id === x));
      if (!ids.length) {
        setMine([]);
        return;
      }
      api<ProjectSummary[]>(`/api/projects?ids=${ids.join(",")}`)
        .then((list) => {
          if (alive) setMine([...list].sort((a, b) => b.updatedAt - a.updatedAt));
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(EVENT, load);
    window.addEventListener("storage", load);
    const timer = setInterval(load, 8000);
    return () => {
      alive = false;
      window.removeEventListener(EVENT, load);
      window.removeEventListener("storage", load);
      clearInterval(timer);
    };
  }, []);
  return { mine };
}

export interface Quota {
  allowed: boolean;
  reason?: string;
  remainingHour: number;
  remainingDay: number;
  remainingBudget: number;
}

/** 今天的剩余次数。输入框旁边和侧栏底部都显示它。 */
export function useQuota(): { quota: Quota | null; model: boolean; refresh: () => void } {
  const [quota, setQuota] = useState<Quota | null>(null);
  const [model, setModel] = useState(true);
  const load = useCallback(() => {
    api<{ quota: Quota; model: boolean }>("/api/quota")
      .then((r) => {
        setQuota(r.quota);
        setModel(r.model);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    window.addEventListener("openline:quota", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("openline:quota", load);
    };
  }, [load]);
  return { quota, model, refresh: load };
}

export function pokeQuota(): void {
  window.dispatchEvent(new Event("openline:quota"));
}
