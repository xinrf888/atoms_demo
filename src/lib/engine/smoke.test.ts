import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { staticCheck } from "@/lib/artifacts/staticCheck";
import { getConfig } from "@/lib/config";
import { createAnthropicCompatClient } from "@/lib/model";
import type { AppSource, Design, Spec, TestPlan } from "@/lib/types";
import { createTeamPipeline } from "./teamPipeline";

/**
 * 真实模型冒烟：默认跳过，设 SMOKE=1 才跑（会消耗 token）。
 * 用来看提示词在真实模型上是否可用：四个阶段各跑一次，再对产物做静态检查。
 */
const smoke = process.env.SMOKE === "1";

describe.skipIf(!smoke)("真实模型冒烟（SMOKE=1 才跑）", () => {
  it("一个想法走完需求、验收计划、设计、代码四个阶段", async () => {
    const env = readFileSync(".env.local", "utf8");
    for (const line of env.split(/\r?\n/)) {
      const i = line.indexOf("=");
      if (i > 0 && !line.startsWith("#")) process.env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const cfg = getConfig();
    const model = createAnthropicCompatClient({
      baseUrl: cfg.modelBaseUrl,
      apiKey: cfg.modelApiKey,
      model: cfg.modelName,
      thinking: "disabled",
      timeoutMs: 240_000,
    });
    const engine = createTeamPipeline(model);
    const t0 = Date.now();
    const lap = () => Math.round((Date.now() - t0) / 100) / 10;

    const o1 = await engine.produce("spec", { mode: "create", idea: process.env.SMOKE_IDEA || "做一个待办清单应用：可以添加任务、勾选完成、删除任务，数据保存在本地" });
    const spec = o1.content as Spec;
    const t1 = lap();
    const o2 = await engine.produce("test_plan", { mode: "create", spec });
    const plan = o2.content as TestPlan;
    const t2 = lap();
    const o3 = await engine.produce("design", { mode: "create", spec, testPlan: plan });
    const design = o3.content as Design;
    const t3 = lap();
    const o4 = await engine.produce("code", { mode: "create", spec, testPlan: plan, design });
    const app = o4.content as AppSource;
    const t4 = lap();
    const check = staticCheck(app, plan);

    console.log(
      JSON.stringify(
        {
          秒: { 需求: t1, 验收计划: t2, 设计: t3, 代码: t4 },
          摘要: [o1.summary, o2.summary, o3.summary, o4.summary],
          项目名: spec.name,
          功能: spec.features.map((f) => f.title),
          检查: plan.checks.map((c) => `${c.title}${c.fresh ? "（重载）" : ""}`),
          钩子: [...new Set(plan.checks.flatMap((c) => c.hooks))],
          决策数: design.decisions.length,
          代码字节: app.bodyHtml.length + app.styles.join("").length,
          静态检查: check,
          token: [o1, o2, o3, o4].map((o) => o.usage),
        },
        null,
        1,
      ),
    );
    console.log(app.bodyHtml.slice(0, 900));
    expect(check.ok, check.problems.join("；")).toBe(true);
  }, 300_000);
});
