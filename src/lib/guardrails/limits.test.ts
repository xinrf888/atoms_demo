import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppConfig } from "@/lib/config";
import { dayKey } from "@/lib/config";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { createRepo, type Repo } from "@/lib/db/repo";
import { checkQuota, consumeRun } from "./limits";

const DAY = 86_400_000;
/** 2026-11-29 10:00（北京时间） */
const T0 = Date.UTC(2026, 10, 29, 2, 0);
const DAY_KEY = dayKey(T0);

let dir: string;
let db: ReturnType<typeof openDatabase>;
let repo: Repo;
const cfg: AppConfig = {
  dataDir: "",
  port: 3000,
  modelBaseUrl: "",
  modelApiKey: "",
  modelName: "",
  dailyTokenBudget: 1000,
  maxConcurrentRuns: 2,
  rateIpPerHour: 20,
  rateIpPerDay: 60,
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "openline-quota-"));
  db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
  repo = createRepo(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("checkQuota", () => {
  it("新访客可以开始", () => {
    expect(checkQuota(repo, "ip", T0, cfg)).toMatchObject({ allowed: true, remainingHour: 20, remainingDay: 60 });
  });

  it("同一来源一小时内超过 20 次就被拒绝", () => {
    for (let i = 0; i < 20; i++) consumeRun(repo, "ip", T0);
    const q = checkQuota(repo, "ip", T0 + 1000, cfg);
    expect(q.allowed).toBe(false);
    expect(q.remainingHour).toBe(0);
  });

  it("换日之后恢复", () => {
    for (let i = 0; i < 20; i++) consumeRun(repo, "ip", T0);
    expect(checkQuota(repo, "ip", T0 + DAY, cfg).allowed).toBe(true);
  });

  it("一天超过 60 次后，即使跨小时也被拒绝", () => {
    for (let h = 0; h < 3; h++) for (let i = 0; i < 20; i++) consumeRun(repo, "ip", T0 + h * 3_600_000);
    const q = checkQuota(repo, "ip", T0 + 10 * 3_600_000, cfg);
    expect(q.allowed).toBe(false);
    expect(q.remainingDay).toBe(0);
  });

  it("全站当天的输出 token 超过预算后，所有人都被拒绝", () => {
    repo.addUsage("other", DAY_KEY, 0, 1001);
    const q = checkQuota(repo, "ip", T0, cfg);
    expect(q.allowed).toBe(false);
    expect(q.reason).toContain("额度");
    expect(q.remainingBudget).toBe(0);
  });

  it("没有记录时剩余额度等于上限", () => {
    expect(DAY_KEY).toBe("2026-11-29");
    expect(checkQuota(repo, "ip", T0, cfg).remainingBudget).toBe(1000);
  });
});
