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

  it("一条检查都没有才算不合格", () => {
    expect(TestPlanSchema.safeParse({ checks: [] }).success).toBe(false);
  });

  it("count 的值写成数字或 >= 数字时保留；写成别的就丢掉这条断言并补一条", () => {
    const mk = (value: string) => ({
      checks: [{ id: "c1", title: "x", hooks: [], steps: [{ action: "click", target: "p" }], expect: [{ assert: "count", target: "p", value }] }],
    });
    expect(TestPlanSchema.parse(mk("1")).checks[0].expect).toEqual([{ assert: "count", target: "p", value: "1" }]);
    expect(TestPlanSchema.parse(mk(">=2")).checks[0].expect).toEqual([{ assert: "count", target: "p", value: ">=2" }]);
    expect(TestPlanSchema.parse(mk("很多")).checks[0].expect).toEqual([{ assert: "visible", target: "p" }]);
  });
});

describe("TestPlanSchema 对模型写的检查很宽容", () => {
  it("把常见的同义写法换成标准写法：fill 变 type、enter 变 press、过长的等待被压到上限", () => {
    const plan = {
      checks: [
        {
          id: "c1",
          title: "能设置分钟数",
          hooks: ["minutes"],
          steps: [
            { action: "fill", target: "[data-test=minutes]", value: "10" },
            { action: "submit", target: "[data-test=minutes]", value: "Enter" },
            { action: "wait", target: "", value: 3000 },
          ],
          expect: [{ assert: "containsText", target: "[data-test=time]", value: "09:5" }],
        },
      ],
    };
    const out = TestPlanSchema.parse(plan);
    expect(out.checks[0].steps).toEqual([
      { action: "type", target: "[data-test=minutes]", value: "10" },
      { action: "press", target: "[data-test=minutes]", value: "Enter" },
      { action: "wait", value: 2000 },
    ]);
    expect(out.checks[0].expect[0]).toEqual({ assert: "text", target: "[data-test=time]", value: "09:5" });
  });

  it("看不懂的动作和断言直接丢掉，不让整份计划作废", () => {
    const plan = {
      checks: [
        {
          id: "c1",
          title: "x",
          hooks: [],
          steps: [{ action: "scroll", target: "window" }, { action: "click", target: "[data-test=a]" }],
          expect: [{ assert: "toHaveScreenshot", target: "body" }, { assert: "visible", target: "[data-test=a]" }],
        },
      ],
    };
    const out = TestPlanSchema.parse(plan);
    expect(out.checks[0].steps).toEqual([{ action: "click", target: "[data-test=a]" }]);
    expect(out.checks[0].expect).toEqual([{ assert: "visible", target: "[data-test=a]" }]);
  });

  it("断言全被丢掉时，补一条“上一步操作的元素看得见”", () => {
    const plan = { checks: [{ id: "c1", title: "x", hooks: [], steps: [{ action: "click", target: "[data-test=b]" }], expect: [{ assert: "magic", target: "x" }] }] };
    const out = TestPlanSchema.parse(plan);
    expect(out.checks[0].expect).toEqual([{ assert: "visible", target: "[data-test=b]" }]);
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
