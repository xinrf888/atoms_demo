import { parse } from "parse5";
import type { AppSource } from "@/lib/types";

/**
 * 把模型写的 HTML 变成平台可以控制的形态，再由平台重新拼装最终文档（ADR-0005）。
 * 这个模块只有纯函数，不碰网络和文件。
 */

/** parse5 默认树里我们用到的字段 */
interface PNode {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string; prefix?: string }[];
  value?: string;
  data?: string;
  childNodes: PNode[];
  content?: PNode;
}

const DROP_IN_BODY = new Set(["base", "link", "iframe", "frame", "frameset", "object", "embed"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style"]);

const isElement = (n: PNode): n is PNode & { tagName: string } => typeof n.tagName === "string";
const kids = (n: PNode | null | undefined): PNode[] => (n ? n.childNodes ?? [] : []);

function find(parent: PNode | null | undefined, tagName: string): PNode | undefined {
  return kids(parent).find((c) => isElement(c) && c.tagName === tagName);
}

function attrsOf(n: PNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of n.attrs ?? []) out[a.name] = a.value;
  return out;
}

function textOf(n: PNode): string {
  return kids(n)
    .map((c) => (typeof c.value === "string" ? c.value : textOf(c)))
    .join("");
}

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 自己序列化，不依赖解析库的序列化行为 */
function serializeNode(n: PNode): string {
  if (n.nodeName === "#text") return escText(String(n.value ?? ""));
  if (n.nodeName === "#comment") return `<!--${n.data ?? ""}-->`;
  if (!isElement(n)) return "";
  const tag = n.tagName;
  const attrs = (n.attrs ?? [])
    .map((a) => (a.value === "" && a.name === a.value ? a.name : `${a.name}="${escAttr(a.value)}"`))
    .join(" ");
  const open = `<${tag}${attrs ? " " + attrs : ""}`;
  const children = tag === "template" ? kids(n.content ?? n) : kids(n);
  if (VOID.has(tag)) return `${open}>`;
  if (RAW_TEXT.has(tag)) return `${open}>${children.map((c) => String(c.value ?? "")).join("")}</${tag}>`;
  const inner = children.map(serializeNode).join("");
  return inner ? `${open}>${inner}</${tag}>` : `${open}></${tag}>`;
}

/** 模型有时会把 HTML 包在 Markdown 围栏里，或者前后带说明文字。只取 HTML 那一段。 */
function extractHtml(raw: string): string {
  let t = raw.trim();
  if (t.includes("```")) {
    const open = t.indexOf("```");
    const lineEnd = t.indexOf("\n", open);
    const close = t.indexOf("```", lineEnd + 1);
    if (lineEnd !== -1 && close !== -1) t = t.slice(lineEnd + 1, close);
  }
  const start = t.search(/<!doctype|<html/i);
  if (start > 0) t = t.slice(start);
  const end = t.toLowerCase().lastIndexOf("</html>");
  if (start !== -1 && end !== -1) t = t.slice(0, end + "</html>".length);
  return t.trim();
}

/** 就地清理：收走样式，丢掉外部资源和不允许的元素 */
function cleanChildren(parent: PNode, styles: string[]): void {
  const kept: PNode[] = [];
  for (const node of kids(parent)) {
    if (isElement(node)) {
      const a = attrsOf(node);
      if (node.tagName === "style") {
        styles.push(textOf(node));
        continue;
      }
      if (node.tagName === "script" && (a.src || ["importmap", "module"].includes((a.type || "").toLowerCase()))) continue;
      if (DROP_IN_BODY.has(node.tagName)) continue;
      cleanChildren(node, styles);
    }
    kept.push(node);
  }
  parent.childNodes = kept;
}

function keepMeta(a: Record<string, string>): boolean {
  return !a.charset && a.name !== "viewport" && !(a["http-equiv"] || "").toLowerCase().includes("content-security-policy");
}

export function parseAppHtml(raw: string): AppSource | null {
  const html = extractHtml(raw);
  if (!html || !/<\/?[a-z][^>]*>/i.test(html)) return null;

  const doc = parse(html, { scriptingEnabled: false }) as unknown as PNode;
  const htmlEl = find(doc, "html");
  const head = find(htmlEl, "head");
  const body = find(htmlEl, "body");
  if (!body) return null;

  let title = "未命名应用";
  const styles: string[] = [];
  const headMeta: string[] = [];
  for (const node of kids(head)) {
    if (!isElement(node)) continue;
    const a = attrsOf(node);
    if (node.tagName === "title") {
      const t = textOf(node).trim();
      if (t) title = t.slice(0, 60);
    } else if (node.tagName === "style") {
      styles.push(textOf(node));
    } else if (node.tagName === "meta" && keepMeta(a)) {
      headMeta.push(serializeNode(node));
    }
  }

  cleanChildren(body, styles);
  const bodyHtml = kids(body)
    .map(serializeNode)
    .join("\n");
  if (!bodyHtml.trim()) return null;

  return { title, styles, headHtml: headMeta.join("\n"), bodyHtml };
}

/** 禁止一切网络请求；只允许内联脚本和样式。"零外部依赖"在运行时也被强制。 */
const CSP =
  "default-src 'unsafe-inline' 'self' data: blob:; connect-src 'none'; img-src data: blob:; " +
  "font-src data:; media-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function headParts(app: AppSource, opts: { runtimeHtml: string; baseCss: string }): string[] {
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    app.headHtml,
    `<title>${escapeHtml(app.title)}</title>`,
    `<style>${opts.baseCss}</style>`,
    app.styles.length ? `<style>${app.styles.join("\n")}</style>` : "",
    opts.runtimeHtml,
    "</head>",
    "<body>",
    app.bodyHtml,
    "</body>",
    "</html>",
  ].filter(Boolean);
}

/** 给工程师看的干净文档：没有运行时和内容安全策略，打回和改代码时作为"上一版代码"交给模型。 */
export function sourceDocument(app: AppSource): string {
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(app.title)}</title>`,
    app.headHtml,
    app.styles.length ? `<style>${app.styles.join("\n")}</style>` : "",
    "</head>",
    "<body>",
    app.bodyHtml,
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 平台拼装的文档：运行时脚本排在所有应用脚本之前。`runtimeHtml` 是已经成形的 script 标签。 */
export function assembleDocument(app: AppSource, opts: { runtimeHtml: string; baseCss: string }): string {
  return headParts(app, opts).join("\n");
}

/** 导出用的独立文档：不带平台运行时，数据存浏览器本地；本地存储不可用时退到内存。 */
export function standaloneDocument(app: AppSource): string {
  const fallback = `<script>try{window.localStorage.setItem("__ol_t","1");window.localStorage.removeItem("__ol_t")}catch(e){(function(){var m={};Object.defineProperty(window,"localStorage",{configurable:true,value:{getItem:function(k){return k in m?m[k]:null},setItem:function(k,v){m[String(k)]=String(v)},removeItem:function(k){delete m[String(k)]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null}}})()})()}</script>`;
  return headParts(app, { runtimeHtml: fallback, baseCss: "" }).join("\n");
}
