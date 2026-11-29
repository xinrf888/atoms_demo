import { ROLE_NAME, ROLE_OF, TERMINAL_RUN_STATUSES, type Run, type Stage, type StageKind } from "@/lib/types";

/**
 * 界面上的话从这里来。简洁档只显示角色名、大白话和状态，不显示任何内部细节（ADR-0003）。
 */

export type LineState = "done" | "running" | "waiting" | "pending" | "error" | "skipped";

const RUNNING: Record<StageKind, string> = {
  spec: "正在理解你的想法",
  test_plan: "正在定义“怎样才算做完”",
  design: "正在设计页面的结构",
  code: "正在编写代码",
  fix: "正在按验收意见修改",
  test_run: "正在预览里逐项检查",
};

const DONE: Record<StageKind, string> = {
  spec: "需求整理好了",
  test_plan: "验收标准写好了",
  design: "设计做好了",
  code: "代码写好了",
  fix: "修改完成了",
  test_run: "检查完了",
};

function lineState(stage: Stage): LineState {
  switch (stage.status) {
    case "done":
      return "done";
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "error":
      return "error";
    case "skipped":
      return "skipped";
    default:
      return "pending";
  }
}

/** 一行怎么说：谁、做了什么、现在什么状态 */
export function stageLine(stage: Stage): { who: string; text: string; state: LineState } {
  const who = ROLE_NAME[ROLE_OF[stage.kind]];
  const state = lineState(stage);
  if (state === "done") return { who, text: stage.summary || DONE[stage.kind], state };
  if (state === "running") return { who, text: RUNNING[stage.kind], state };
  if (state === "waiting") return { who, text: "等预览里的检查跑完（请保持这个页面打开）", state };
  if (state === "error") return { who, text: stage.error?.message || "这一步没有成功", state };
  return { who, text: "排队中", state };
}

export function isRunActive(run: Run | null | undefined): boolean {
  return !!run && !TERMINAL_RUN_STATUSES.has(run.status);
}

export type Tone = "busy" | "ask" | "ok" | "bad";

/** 整个运行现在怎么样，一句话 */
export function headline(run: Run | null): { text: string; tone: Tone } | null {
  if (!run) return null;
  switch (run.status) {
    case "queued":
      return { text: "排队中，马上开始", tone: "busy" };
    case "running": {
      const current = run.stages.find((s) => s.status === "running");
      return { text: current ? stageLine(current).text : "正在进行", tone: "busy" };
    }
    case "awaiting_gate":
      return { text: "请确认一下需求", tone: "ask" };
    case "awaiting_client":
      return { text: "正在预览里验收", tone: "busy" };
    case "awaiting_attention":
      return { text: "需要你决定", tone: "ask" };
    case "completed":
      return { text: "已完成", tone: "ok" };
    case "failed":
      return { text: run.error?.message || "有一步没有成功", tone: "bad" };
    case "interrupted":
      return { text: "上次进行到一半中断了", tone: "bad" };
  }
}

/** 进度按主线算；打回的轮次不重复计入，但还在返修时进度条退一格 */
export function progressOf(run: Run | null): { done: number; total: number } | null {
  if (!run || !run.stages.length) return null;
  const main: StageKind[] = [];
  for (const s of run.stages) if (s.kind !== "fix" && !main.includes(s.kind)) main.push(s.kind);
  let done = 0;
  for (const kind of main) {
    const first = run.stages.find((s) => s.kind === kind)!;
    if (first.status === "done") done += 1;
  }
  // 等用户确认需求时，需求这一步其实已经做完了
  if (run.status === "awaiting_gate" && run.stages.some((s) => s.kind === "spec" && s.status === "running") && done === 0) done += 1;
  const last = run.stages.at(-1)!;
  if (run.fixCount > 0 && last.kind !== "fix" && last.status !== "done" && done > 0) done -= 1;
  return { done, total: main.length };
}

/** 访客编号。站点是 HTTP，浏览器里没有 randomUUID，所以用 getRandomValues */
export function randomId(fill: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let s = "";
  for (const b of fill(16)) s += b.toString(16).padStart(2, "0");
  return s;
}
