import { describe, expect, it } from "vitest";
import { DesignSchema, SpecSchema, TestPlanSchema } from "./schemas";

const validSpec = {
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
};

const omit = (o: object, key: string) => {
  const copy = { ...o } as Record<string, unknown>;
  delete copy[key];
  return copy;
};

describe("SpecSchema", () => {
  it("接受合格的需求规格", () => {
    expect(SpecSchema.safeParse(validSpec).success).toBe(true);
  });

  it("没有功能时不合格", () => {
    expect(SpecSchema.safeParse(omit(validSpec, "features")).success).toBe(false);
  });

  it("redesign 缺省为否，写成'是'也算真", () => {
    expect(SpecSchema.parse(omit(validSpec, "redesign")).redesign).toBe(false);
    expect(SpecSchema.parse({ ...omit(validSpec, "redesign"), redesign: "是" }).redesign).toBe(true);
  });
});

describe("TestPlanSchema", () => {
  it("接受合格的验收计划", () => {
    const plan = {
      checks: [
        {
          id: "c1",
          title: "能添加任务",
          hooks: ["add"],
          steps: [{ action: "type", target: "[data-test=input]", value: "买牛奶" }],
          expect: [{ assert: "count", target: "[data-test=item]", value: ">=1" }],
        },
      ],
      summary: "测试员写下了 1 条验收标准",
    };
    expect(TestPlanSchema.safeParse(plan).success).toBe(true);
  });

  it("没有断言的检查不合格", () => {
    const plan = { checks: [{ id: "c1", title: "x", hooks: [], steps: [], expect: [] }] };
    expect(TestPlanSchema.safeParse(plan).success).toBe(false);
  });

  it("count 的值只能是数字或 >= 数字", () => {
    const mk = (value: string) => ({
      checks: [{ id: "c1", title: "x", hooks: [], steps: [], expect: [{ assert: "count", target: "p", value }] }],
    });
    expect(TestPlanSchema.safeParse(mk("1")).success).toBe(true);
    expect(TestPlanSchema.safeParse(mk(">=2")).success).toBe(true);
    expect(TestPlanSchema.safeParse(mk("很多")).success).toBe(false);
  });
});

describe("DesignSchema", () => {
  it("接受带决策列表的设计", () => {
    const design = {
      layout: ["顶部输入", "列表"],
      components: [{ name: "TaskItem", purpose: "一行任务" }],
      dataModel: [{ entity: "Task", fields: "id, title, done" }],
      interactions: ["点勾选切换完成"],
      style: { palette: "暖白", font: "系统字体", mood: "安静" },
      decisions: [{ title: "数据存本地", choice: "localStorage", rationale: "无需登录", rejected: "服务端数据库" }],
      summary: "架构师把页面分成了两块",
    };
    expect(DesignSchema.safeParse(design).success).toBe(true);
  });
});
