import { describe, expect, it } from "vitest";
import { assembleDocument, parseAppHtml, standaloneDocument } from "./html";

const full = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  "<title>待办</title><style>body{color:red}</style>",
  '<script src="https://cdn.example.com/x.js"></script>',
  '<link rel="stylesheet" href="https://cdn.example.com/x.css">',
  "</head><body><h1>你好</h1>",
  "<script>document.querySelector('h1').textContent='Hi';</script>",
  "<p>结尾</p></body></html>",
].join("");

describe("parseAppHtml", () => {
  it("完整文档：取到标题、样式、正文，外部脚本和样式被丢弃", () => {
    const app = parseAppHtml(full);
    expect(app).not.toBeNull();
    expect(app!.title).toBe("待办");
    expect(app!.styles).toEqual(["body{color:red}"]);
    expect(app!.bodyHtml).toContain("<h1>你好</h1>");
    expect(app!.bodyHtml).toContain("textContent='Hi'");
    expect(app!.bodyHtml).not.toContain("cdn.example.com");
  });

  it("内联脚本留在正文里原来的位置", () => {
    const app = parseAppHtml(full);
    const html = app!.bodyHtml;
    expect(html.indexOf("<h1>你好</h1>")).toBeLessThan(html.indexOf("<script>"));
    expect(html.indexOf("<script>")).toBeLessThan(html.indexOf("<p>结尾</p>"));
  });

  it("带 Markdown 围栏也能解析", () => {
    const app = parseAppHtml("```html\n" + full + "\n```");
    expect(app?.title).toBe("待办");
  });

  it("不是 HTML 时返回 null", () => {
    expect(parseAppHtml("好的，这是一个待办应用。")).toBeNull();
    expect(parseAppHtml("")).toBeNull();
  });

  it("丢掉 base、内联框架和插件对象", () => {
    const app = parseAppHtml(
      '<html><head><base href="https://evil.test/"></head><body><p>a</p><iframe src="https://evil.test"></iframe><object data="x"></object><embed src="y"><p>b</p></body></html>',
    );
    expect(app!.bodyHtml).toBe("<p>a</p>\n<p>b</p>");
    expect(app!.headHtml).not.toContain("base");
  });

  it("没有标题时用默认名", () => {
    expect(parseAppHtml("<p>x</p>")!.title).toBe("未命名应用");
  });
});

describe("assembleDocument", () => {
  it("运行时在应用脚本之前，并禁止联网", () => {
    const app = parseAppHtml(full)!;
    const doc = assembleDocument(app, { runtimeHtml: "<script>window.__RUNTIME__=1</script>", baseCss: "html{}" });
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc).toContain('<html lang="zh-CN">');
    expect(doc).toContain("connect-src 'none'");
    // 自提交要放行（很多应用用 <form> 提交来添加条目），外传被 connect-src 挡住
    expect(doc).toContain("form-action 'self'");
    expect(doc).toContain("<style>html{}</style>");
    expect(doc).toContain("<style>body{color:red}</style>");
    expect(doc.indexOf("__RUNTIME__")).toBeLessThan(doc.indexOf("textContent='Hi'"));
  });
});

describe("standaloneDocument", () => {
  it("不含平台运行时，保留应用脚本和样式", () => {
    const app = parseAppHtml(full)!;
    const doc = standaloneDocument(app);
    expect(doc).toContain("textContent='Hi'");
    expect(doc).toContain("body{color:red}");
    expect(doc).not.toContain("__OPENLINE_SEED__");
  });
});
