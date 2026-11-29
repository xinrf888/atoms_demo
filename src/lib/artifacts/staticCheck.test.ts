import { describe, expect, it } from "vitest";
import type { TestPlan } from "@/lib/types";
import { parseAppHtml } from "./html";
import { staticCheck } from "./staticCheck";

const plan: TestPlan = {
  checks: [
    {
      id: "c1",
      title: "能添加任务",
      hooks: ["add", "input"],
      steps: [{ action: "click", target: "[data-test=add]" }],
      expect: [{ assert: "visible", target: "[data-test=add]" }],
    },
  ],
};

function appWith(body: string) {
  return parseAppHtml(`<html><body>${body}</body></html>`)!;
}

describe("staticCheck", () => {
  it("脚本有语法错误时不通过，并指出是语法错误", () => {
    const r = staticCheck(appWith("<button data-test='add'></button><input data-test='input'><script>function (</script>"), plan);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("语法错误");
  });

  it("缺少验收要求的钩子时点名", () => {
    const r = staticCheck(appWith("<button data-test='add'></button>"), plan);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("input");
  });

  it("引用外部资源时不通过", () => {
    const raw = {
      title: "x",
      styles: [],
      headHtml: "",
      bodyHtml: "<button data-test='add'></button><input data-test='input'><script src='https://x.test/a.js'></script>",
    };
    const r = staticCheck(raw, plan);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("外部");
  });

  it("超过大小上限时不通过", () => {
    const big = "<p>" + "a".repeat(210_000) + "</p>";
    const r = staticCheck(appWith(big), plan);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("大小");
  });

  it("全部合格时通过", () => {
    const r = staticCheck(
      appWith("<button data-test='add'></button><input data-test=\"input\"><script>document.body.classList.add('ok')</script>"),
      plan,
    );
    expect(r).toEqual({ ok: true, problems: [] });
  });
});
