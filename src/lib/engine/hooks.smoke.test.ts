import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAppHtml } from "@/lib/artifacts/html";
import { missingHooks } from "@/lib/artifacts/patches";
import { staticCheck } from "@/lib/artifacts/staticCheck";
import { getConfig } from "@/lib/config";
import { createAnthropicCompatClient } from "@/lib/model";
import type { ModelClient, ModelRequest } from "@/lib/model";
import type { AppSource, Design, Spec, TestPlan, Usage } from "@/lib/types";
import { HOOK_FILL_MAX_TOKENS } from "./hooks";
import { HOOK_FILL_SYSTEM, SYSTEM } from "./prompts";
import { createTeamPipeline } from "./teamPipeline";

/**
 * 真实模型冒烟：默认跳过，设 SMOKE=1 才跑（会消耗 token）。
 * 四个想法各走一遍"需求 → 验收计划 → 设计 → 代码（含补钩子）"，统计：静态检查通过数、补丁一次补齐的比例、整份重写的比例、补钩子多花的秒数。
 * 串行跑（账户并发上限 5 到 10 个请求）。配置从主工作区的 .env.local 读，路径可用 SMOKE_ENV 覆盖；密钥不会打印。
 */
const smoke = process.env.SMOKE === "1";

type CallKind = "spec" | "test_plan" | "design" | "code" | "patch" | "rewrite";
interface CallRecord {
  kind: CallKind;
  ms: number;
  usage: Usage;
  text: string;
}

/** 包一层记录每次调用的种类、耗时、用量和原文 */
function instrument(inner: ModelClient): { client: ModelClient; log: CallRecord[] } {
  const kindOf = (req: ModelRequest): CallKind => {
    if (req.system === HOOK_FILL_SYSTEM) return req.maxTokens === HOOK_FILL_MAX_TOKENS.patch ? "patch" : "rewrite";
    if (req.system === SYSTEM.spec) return "spec";
    if (req.system === SYSTEM.test_plan) return "test_plan";
    if (req.system === SYSTEM.design) return "design";
    return "code";
  };
  const log: CallRecord[] = [];
  const record = (req: ModelRequest, t0: number, r: { text: string; usage: Usage }) => {
    log.push({ kind: kindOf(req), ms: Date.now() - t0, usage: r.usage, text: r.text });
  };
  return {
    log,
    client: {
      async complete(req) {
        const t0 = Date.now();
        const r = await inner.complete(req);
        record(req, t0, r);
        return r;
      },
      async stream(req, onDelta) {
        const t0 = Date.now();
        const r = await inner.stream(req, onDelta);
        record(req, t0, r);
        return r;
      },
    },
  };
}

function loadEnv(path: string): void {
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0 || line.startsWith("#")) continue;
    const value = line.slice(i + 1).trim();
    process.env[line.slice(0, i).trim()] = value.replace(/^["']|["']$/g, "");
  }
}

const IDEAS: { name: string; idea: string }[] = [
  { name: "待办清单", idea: "做一个待办清单应用：可以添加任务、勾选完成、删除任务，数据保存在本地" },
  { name: "习惯打卡", idea: "做一个习惯打卡应用：可以添加习惯、每天打卡、查看连续打卡的天数，数据保存在本地" },
  { name: "番茄钟", idea: "做一个番茄钟应用：可以设置时长、开始、暂停、重置，结束时提示，并显示今天完成了几个番茄" },
  { name: "倒计时", idea: "做一个倒计时应用：可以添加多个倒计时、设置目标日期和时间，显示剩余的天、小时、分钟、秒" },
];

describe.skipIf(!smoke)("真实模型冒烟：代码阶段自动补齐钩子（SMOKE=1 才跑）", () => {
  it("四个想法各走一遍四个阶段，统计补钩子的效果", async () => {
    loadEnv(process.env.SMOKE_ENV ?? "D:/atoms/.env.local");
    const cfg = getConfig();
    const base = createAnthropicCompatClient({ baseUrl: cfg.modelBaseUrl, apiKey: cfg.modelApiKey, model: cfg.modelName, thinking: "disabled", timeoutMs: 240_000 });
    const { client, log } = instrument(base);
    const engine = createTeamPipeline(client);

    const rows: Record<string, string | number>[] = [];
    for (const { name, idea } of IDEAS) {
      log.length = 0;
      const t0 = Date.now();
      try {
        const o1 = await engine.produce("spec", { mode: "create", idea });
        const spec = o1.content as Spec;
        const o2 = await engine.produce("test_plan", { mode: "create", spec });
        const plan = o2.content as TestPlan;
        const o3 = await engine.produce("design", { mode: "create", spec, testPlan: plan });
        const design = o3.content as Design;
        const tCode = Date.now();
        const o4 = await engine.produce("code", { mode: "create", spec, testPlan: plan, design });
        const codeWall = Date.now() - tCode;
        const total = Date.now() - t0;
        const app = o4.content as AppSource;

        // 补钩子之前的样子：工程师那一次流式输出的原文
        const codeCall = log.find((c) => c.kind === "code")!;
        const before = parseAppHtml(codeCall.text)!;
        const beforeCheck = staticCheck(before, plan);
        const afterCheck = staticCheck(app, plan);
        const beforeMissing = missingHooks(before, plan);
        const afterMissing = missingHooks(app, plan);
        // "缺"的钩子里，有多少其实是脚本在运行时用 setAttribute / dataset 设上的（静态检查的正则看不到）
        const runtimeSet = beforeMissing.filter((h) =>
          new RegExp(`(setAttribute\\s*\\(\\s*["']data-test["']\\s*,\\s*["']${h}["']|dataset\\.test\\s*=\\s*["']${h}["'])`).test(before.bodyHtml),
        );
        const patchCalls = log.filter((c) => c.kind === "patch");
        const rewriteCalls = log.filter((c) => c.kind === "rewrite");
        const fills = [...patchCalls, ...rewriteCalls];
        const fillMs = fills.reduce((s, c) => s + c.ms, 0);
        const fillTokens = fills.reduce((s, c) => s + c.usage.inputTokens + c.usage.outputTokens, 0);
        const route = !beforeMissing.length ? "不缺" : rewriteCalls.length ? "整份重写" : afterMissing.length ? "失败" : "补丁";
        const brief = (r: { ok: boolean; problems: string[] }) => (r.ok ? "通过" : r.problems.map((p) => p.slice(0, 14)).join("；"));

        rows.push({
          想法: name,
          钩子数: [...new Set(plan.checks.flatMap((c) => c.hooks))].length,
          补前缺: beforeMissing.join("、") || "—",
          其中运行时已设: runtimeSet.join("、") || "—",
          补后缺: afterMissing.join("、") || "—",
          路径: route,
          补前静态检查: brief(beforeCheck),
          补后静态检查: brief(afterCheck),
          代码秒: Math.round(codeCall.ms / 100) / 10,
          补钩子秒: Math.round(fillMs / 100) / 10,
          补钩子Token: fillTokens,
          代码阶段秒: Math.round(codeWall / 100) / 10,
          四阶段秒: Math.round(total / 100) / 10,
        });
      } catch (e) {
        rows.push({ 想法: name, 钩子数: "?", 补前缺: "?", 其中运行时已设: "?", 补后缺: "?", 路径: "阶段出错", 补前静态检查: (e as Error).message, 补后静态检查: "—", 代码秒: 0, 补钩子秒: 0, 补钩子Token: 0, 代码阶段秒: 0, 四阶段秒: Math.round((Date.now() - t0) / 100) / 10 });
      }

      for (const c of log.filter((x) => x.kind === "patch" || x.kind === "rewrite")) {
        const tests = [...c.text.matchAll(/data-test\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
        console.log(`[${name}] ${c.kind} ${c.ms}ms 输出里能搜到的 data-test：${JSON.stringify([...new Set(tests)])}\n${c.text.slice(0, 300)}`);
      }
    }

    const cols = Object.keys(rows[0]);
    const line = (r: Record<string, string | number>) => `| ${cols.map((c) => r[c]).join(" | ")} |`;
    console.log(["", `| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`, ...rows.map(line)].join("\n"));
    const count = (k: string, v: string) => rows.filter((r) => r[k] === v).length;
    console.log(
      JSON.stringify(
        {
          模型: cfg.modelName,
          补前静态检查通过: rows.filter((r) => r.补前静态检查 === "通过").length,
          补后静态检查通过: rows.filter((r) => r.补后静态检查 === "通过").length,
          补丁一次补齐: count("路径", "补丁"),
          整份重写: count("路径", "整份重写"),
          不缺: count("路径", "不缺"),
          失败: count("路径", "失败"),
          平均补钩子秒: Math.round(rows.reduce((s, r) => s + Number(r.补钩子秒), 0) * 10 / rows.length) / 10,
        },
        null,
        1,
      ),
    );
    for (const r of rows) if (r.路径 !== "阶段出错") expect(r.补后缺, String(r.想法)).toBe("—");
  }, 900_000);
});
