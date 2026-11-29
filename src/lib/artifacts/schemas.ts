import { z } from "zod";

/**
 * 引擎与平台之间的契约：每个模型阶段输出一份 JSON，这里定义它长什么样（见 docs/architecture.md 5.6）。
 * `summary` 是给不懂代码的人看的一句话，平台会把它单独取出来。
 */

const id = z.coerce.string().max(40);
const selector = z.string().min(1).max(120);

export const StepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click"), target: selector }),
  z.object({ action: z.literal("type"), target: selector, value: z.string().max(200) }),
  z.object({ action: z.literal("press"), target: selector.optional(), value: z.string().min(1).max(20) }),
  z.object({ action: z.literal("wait"), value: z.number().int().min(0).max(2000) }),
]);

export const AssertionSchema = z.discriminatedUnion("assert", [
  z.object({ assert: z.literal("count"), target: selector, value: z.string().regex(/^(>=\d+|\d+)$/) }),
  z.object({ assert: z.enum(["text", "value"]), target: selector, value: z.string().min(1).max(200) }),
  z.object({ assert: z.literal("checked"), target: selector, value: z.boolean() }),
  z.object({ assert: z.enum(["visible", "absent"]), target: selector }),
]);

export const CheckSchema = z.object({
  id,
  title: z.string().min(1).max(40),
  hooks: z.array(z.string().min(1).max(40)).max(8).default([]),
  fresh: z.boolean().optional(),
  steps: z.array(StepSchema).max(12).default([]),
  expect: z.array(AssertionSchema).min(1).max(6),
});

const TRUTHY = new Set([true, 1, "true", "True", "TRUE", "是", "yes", "Yes", "1"]);

export const SpecSchema = z.object({
  name: z.string().min(1).max(40),
  oneLiner: z.string().min(1).max(120),
  audience: z.string().max(200).default(""),
  problem: z.string().max(300).default(""),
  features: z
    .array(
      z.object({
        id,
        title: z.string().min(1).max(60),
        description: z.string().max(200),
        criterion: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(6),
  outOfScope: z.array(z.string().max(100)).max(10).default([]),
  assumptions: z.array(z.string().max(200)).max(8).default([]),
  data: z.array(z.string().max(100)).max(10).default([]),
  redesign: z.preprocess((v) => TRUTHY.has(v as string | number | boolean), z.boolean()),
  summary: z.string().max(200).default(""),
});

export const TestPlanSchema = z.object({
  checks: z.array(CheckSchema).min(1).max(10),
  summary: z.string().max(200).default(""),
});

export const DesignSchema = z.object({
  layout: z.array(z.string().max(200)).max(10).default([]),
  components: z.array(z.object({ name: z.string().max(60), purpose: z.string().max(200) })).max(20).default([]),
  dataModel: z.array(z.object({ entity: z.string().max(60), fields: z.string().max(200) })).max(10).default([]),
  interactions: z.array(z.string().max(200)).max(15).default([]),
  style: z.object({ palette: z.string().max(200), font: z.string().max(120), mood: z.string().max(120) }),
  decisions: z
    .array(z.object({ title: z.string().max(80), choice: z.string().max(200), rationale: z.string().max(300), rejected: z.string().max(200) }))
    .max(10)
    .default([]),
  summary: z.string().max(200).default(""),
});

export const CheckResultSchema = z.object({
  id: z.string().max(40),
  title: z.string().max(80),
  status: z.enum(["passed", "failed", "error"]),
  failure: z
    .object({
      step: z.string().max(400),
      kind: z.enum(["action", "assertion", "runtime"]),
      target: z.string().max(200),
      expected: z.string().max(400),
      actual: z.string().max(400),
      message: z.string().max(600),
    })
    .optional(),
  durationMs: z.number().int().min(0).max(120_000),
});

/** 浏览器回传的验收报告。回传的内容来自外部，所以必须校验。 */
export const TestReportSchema = z.object({
  checks: z.array(CheckResultSchema).max(30),
  runtimeErrors: z.array(z.object({ message: z.string().max(600), checkId: z.string().max(40).nullable() })).max(50),
  passed: z.number().int().min(0).max(30),
  total: z.number().int().min(0).max(30),
});

export type SpecOutput = z.infer<typeof SpecSchema>;
export type TestPlanOutput = z.infer<typeof TestPlanSchema>;
export type DesignOutput = z.infer<typeof DesignSchema>;
