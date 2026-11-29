/**
 * 全站上限与配置。默认值集中在这里，都能用环境变量覆盖（见需求文档 NFR-06）。
 */
export const LIMITS = {
  maxPromptChars: 2000,
  gateAutoContinueMs: 20_000,
  maxGateRevisions: 3,
  maxFixRounds: 2,
  maxAppSourceBytes: 200_000,
  maxAppDataBytes: 256_000,
  rateIpPerHour: 20,
  rateIpPerDay: 60,
  maxConcurrentRuns: 2,
  stageTimeoutMs: {
    spec: 60_000,
    test_plan: 60_000,
    design: 60_000,
    code: 240_000,
    fix: 240_000,
  } as Record<string, number>,
  maxTokens: {
    spec: 1500,
    test_plan: 2000,
    design: 2000,
    code: 16_000,
    fix: 16_000,
  } as Record<string, number>,
  /** 浏览器里执行整份验收计划的时间上限 */
  testRunTimeoutMs: 60_000,
} as const;

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export interface AppConfig {
  dataDir: string;
  port: number;
  modelBaseUrl: string;
  modelApiKey: string;
  modelName: string;
  dailyTokenBudget: number;
  maxConcurrentRuns: number;
  rateIpPerHour: number;
  rateIpPerDay: number;
}

/** 在调用时读取环境变量，测试里可以先改环境再取配置 */
export function getConfig(): AppConfig {
  return {
    dataDir: process.env.DATA_DIR || "./data",
    port: int("PORT", 3000),
    modelBaseUrl: (process.env.MODEL_BASE_URL || "").replace(/\/+$/, ""),
    modelApiKey: process.env.MODEL_API_KEY || "",
    modelName: process.env.MODEL_NAME || "",
    dailyTokenBudget: int("DAILY_TOKEN_BUDGET", 1_500_000),
    maxConcurrentRuns: int("MAX_CONCURRENT_RUNS", LIMITS.maxConcurrentRuns),
    rateIpPerHour: int("RATE_IP_PER_HOUR", LIMITS.rateIpPerHour),
    rateIpPerDay: int("RATE_IP_PER_DAY", LIMITS.rateIpPerDay),
  };
}

/** 限流和预算按北京时间换日 */
export function dayKey(ts: number): string {
  return new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
}
