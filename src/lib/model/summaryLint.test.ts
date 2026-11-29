import { describe, expect, it } from "vitest";
import { FallbackSummary, isPlainSummary } from "./summaryLint";
import type { ModelStage } from "@/lib/types";

describe("isPlainSummary · 合格", () => {
  it.each([
    "已完成需求整理",
    "产品经理已经把你的想法整理成了需求",
    "工程师正在写代码，请稍等",
    "验收 5 条里有 4 条通过，还差一条",
    "测试员列了 6 条验收清单，等会儿逐条检查",
  ])("%s", (text) => {
    expect(isPlainSummary(text)).toBe(true);
  });
});

describe("isPlainSummary · 不合格", () => {
  it("计划里的三个反例", () => {
    expect(isPlainSummary("Plan confirmed, proceed directly.")).toBe(false);
    expect(isPlainSummary("写入 /workspace/.atoms/ATOMS.md")).toBe(false);
    expect(isPlainSummary("请查看 src/lib/types.ts")).toBe(false);
  });

  it.each([
    ["文件路径", "结果保存在 ./data/out.json"],
    ["文件路径（Windows）", "结果保存在 C:\\atoms\\out.json"],
    ["斜杠命令", "已执行 /clear 命令"],
    ["扩展名", "页面已生成 index.html"],
    ["扩展名", "组件写在了 App.tsx 里"],
    ["JSON", "模型返回的 JSON 不合格"],
    ["token", "本次消耗 1200 tokens"],
    ["schema", "按 schema 校验通过"],
    ["prompt", "prompt 已更新"],
    ["workspace", "workspace 已清理"],
    ["提示词", "提示词已更新"],
    ["代码围栏", "```html\n<div></div>\n```"],
    ["反引号", "用 `add` 按钮添加"],
    ["HTML 标签", "缺少 <body> 标签"],
    ["太长", "这".repeat(61)],
    ["为空", ""],
    ["只有空白", "   \n  "],
  ])("%s：%s", (_label, text) => {
    expect(isPlainSummary(text)).toBe(false);
  });

  it("60 个字符刚好可以", () => {
    expect(isPlainSummary("这".repeat(60))).toBe(true);
  });
});

describe("FallbackSummary", () => {
  it("五个阶段都有，且都能给不懂代码的人看", () => {
    const stages: ModelStage[] = ["spec", "test_plan", "design", "code", "fix"];
    expect(Object.keys(FallbackSummary).sort()).toEqual([...stages].sort());
    for (const stage of stages) {
      expect(FallbackSummary[stage].length).toBeGreaterThan(0);
      expect(isPlainSummary(FallbackSummary[stage])).toBe(true);
    }
  });
});
