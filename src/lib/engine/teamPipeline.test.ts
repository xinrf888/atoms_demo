import { describe, expect, it } from "vitest";
import { createFakeModelClient, ModelUnavailableError } from "@/lib/model";
import type { Spec, TestPlan } from "@/lib/types";
import type { StageInput } from "./types";
import { EngineError } from "./types";
import { createTeamPipeline } from "./teamPipeline";

const specJson = JSON.stringify({
  name: "待办清单",
  oneLiner: "一个简单的待办应用",
  audience: "想理清每天要做的事的人",
  problem: "事情多了容易漏",
  features: [{ id: "f1", title: "添加任务", description: "输入后回车添加", criterion: "输入文字后列表里出现这条任务" }],
  outOfScope: ["登录"],
  assumptions: ["数据只存在本机"],
  data: ["任务列表"],
  redesign: false,
  summary: "产品经理已经把你的想法整理成了需求",
});

const planJson = JSON.stringify({
  checks: [
    {
      id: "c1",
      title: "能添加任务",
      hooks: ["add", "input"],
      steps: [{ action: "click", target: "[data-test=add]" }],
      expect: [{ assert: "visible", target: "[data-test=add]" }],
    },
  ],
  summary: "测试员写下了 1 条验收标准",
});

const html = '<!doctype html><html lang="zh-CN"><head><title>待办</title></head><body><button data-test="add">添加</button></body></html>';

const base: StageInput = { mode: "create", idea: "做一个待办清单" };

describe("createTeamPipeline", () => {
  it("需求阶段：输出符合格式，摘要取模型给的那句", async () => {
    const model = createFakeModelClient([specJson]);
    const out = await createTeamPipeline(model).produce("spec", base);
    expect((out.content as Spec).name).toBe("待办清单");
    expect(out.summary).toBe("产品经理已经把你的想法整理成了需求");
    expect(out.prompt.prompt).toContain("做一个待办清单");
    expect(model.calls[0].maxTokens).toBe(1500);
  });

  it("摘要里有不懂代码的人看不懂的词时，换成预置的一句话", async () => {
    const dirty = JSON.stringify({ ...JSON.parse(specJson), summary: "Plan confirmed, 已写入 /workspace/ATOMS.md" });
    const out = await createTeamPipeline(createFakeModelClient([dirty])).produce("spec", base);
    expect(out.summary).toBe("产品经理已经把你的想法整理成了需求");
  });

  it("验收计划阶段：提示词里带着需求，输出通过格式校验", async () => {
    const model = createFakeModelClient([planJson]);
    const spec = JSON.parse(specJson);
    const out = await createTeamPipeline(model).produce("test_plan", { mode: "create", spec });
    expect((out.content as TestPlan).checks[0].id).toBe("c1");
    expect(model.calls[0].prompt).toContain("添加任务");
    expect(out.summary.length).toBeGreaterThan(0);
  });

  it("代码阶段：HTML 被解析成交付物，片段逐个交给 onDelta", async () => {
    const chunks: string[] = [];
    const model = createFakeModelClient([html]);
    const out = await createTeamPipeline(model).produce("code", { mode: "create", spec: JSON.parse(specJson), testPlan: JSON.parse(planJson).checks ? { checks: JSON.parse(planJson).checks } : undefined }, (c) => chunks.push(c));
    expect((out.content as { title: string }).title).toBe("待办");
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.join("")).toContain("<button");
    expect(model.calls[0].prompt).toContain("[data-test=add]");
    expect(out.summary).not.toMatch(/token|JSON|workspace/);
  });

  it("打回阶段：提示词里有失败的检查和上一版代码", async () => {
    const model = createFakeModelClient([html]);
    const report = {
      checks: [
        {
          id: "c1",
          title: "能添加任务",
          status: "failed" as const,
          failure: { step: "0", kind: "assertion" as const, target: "[data-test=add]", expected: "可见", actual: "不可见", message: "找不到元素" },
          durationMs: 3,
        },
      ],
      runtimeErrors: [],
      passed: 0,
      total: 1,
    };
    await createTeamPipeline(model).produce("fix", { mode: "update", spec: JSON.parse(specJson), testPlan: { checks: JSON.parse(planJson).checks }, appHtml: html, report });
    expect(model.calls[0].prompt).toContain("找不到元素");
    expect(model.calls[0].prompt).toContain(html);
  });

  it("模型两次都输出不合格的内容时，抛出格式错误", async () => {
    const model = createFakeModelClient(["这不是 JSON", "还是不是 JSON"]);
    await expect(createTeamPipeline(model).produce("spec", base)).rejects.toMatchObject({ name: "EngineError", code: "ARTIFACT_INVALID" });
  });

  it("模型服务不可用时，翻译成用户看得懂的错误", async () => {
    const model = createFakeModelClient([]);
    model.complete = async () => {
      throw new ModelUnavailableError("HTTP 503", { status: 503, body: "oops" });
    };
    const err = await createTeamPipeline(model).produce("spec", base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).code).toBe("MODEL_UNAVAILABLE");
    expect((err as EngineError).message).not.toMatch(/HTTP|503/);
  });
});
