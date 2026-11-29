import { dayKey, type AppConfig } from "@/lib/config";
import type { Repo } from "@/lib/db/repo";

/**
 * 额度与限流（需求文档 NFR-06）。同一个来源：每小时、每天各有一个次数上限；
 * 全站每天有一个输出 token 预算。时间都按北京时间算。
 */

export interface Quota {
  allowed: boolean;
  /** 不允许时给用户看的原因 */
  reason?: string;
  remainingHour: number;
  remainingDay: number;
  remainingBudget: number;
}

const HOUR = 3_600_000;
/** 同一个来源在"当前这一小时"里的计数，单独存一行 */
const hourKey = (key: string, now: number) => `${key}#${Math.floor(now / HOUR)}`;

export function consumeRun(repo: Repo, key: string, now: number): void {
  const day = dayKey(now);
  repo.addRunCount(key, day);
  repo.addRunCount(hourKey(key, now), day);
}

export function checkQuota(repo: Repo, key: string, now: number, cfg: AppConfig): Quota {
  const day = dayKey(now);
  const runsDay = repo.usageOf(key, day).runs;
  const runsHour = repo.usageOf(hourKey(key, now), day).runs;
  const remainingHour = Math.max(0, cfg.rateIpPerHour - runsHour);
  const remainingDay = Math.max(0, cfg.rateIpPerDay - runsDay);
  const remainingBudget = Math.max(0, cfg.dailyTokenBudget - repo.dayOutputTokens(day));

  if (remainingBudget <= 0) {
    return { allowed: false, reason: "今天的生成额度已经用完了。已有的项目和示例仍然可以查看。", remainingHour, remainingDay, remainingBudget };
  }
  if (remainingHour <= 0) {
    return { allowed: false, reason: "这个小时内生成的次数已经用完，请稍后再试。", remainingHour, remainingDay, remainingBudget };
  }
  if (remainingDay <= 0) {
    return { allowed: false, reason: "今天生成的次数已经用完了，明天再来，或者先看看示例项目。", remainingHour, remainingDay, remainingBudget };
  }
  return { allowed: true, remainingHour, remainingDay, remainingBudget };
}
