#!/usr/bin/env node
/**
 * 模型探针：独立脚本，只用 Node 内置模块，不依赖仓库里的任何代码。
 *
 * 用法：node --env-file=D:/atoms/.env.local scripts/probe.mjs
 * 读取 MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME；结果写到 docs/probe-result.md。
 * 密钥只用于请求头，不会写进任何文件，也不会打印。
 *
 * 两组测量：
 *   A. 代码生成：5 个想法各发一次流式请求，要求写完整的 HTML 小应用；分别用"默认（先思考）"和"关闭思考"两种配置，
 *      统计输出 token、耗时、首字延迟、tokens/秒，以及 doctype/html、body、外链、data-test、围栏、是否被截断。
 *   B. JSON 输出：同一个"需求规格"请求发 3 次（默认配置），统计能被 JSON.parse 解析且字段齐全的比例。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_URL = (process.env.MODEL_BASE_URL || "").replace(/\/+$/, "");
const API_KEY = process.env.MODEL_API_KEY || "";
const MODEL = process.env.MODEL_NAME || "";
if (!BASE_URL || !API_KEY || !MODEL) {
  console.error("缺少环境变量：MODEL_BASE_URL / MODEL_API_KEY / MODEL_NAME（用 --env-file 指定 .env.local）");
  process.exit(1);
}

const ENDPOINT = `${BASE_URL}/v1/messages`;
const RESULT_FILE = new URL("../docs/probe-result.md", import.meta.url);
const DUMP_DIR = join(tmpdir(), "atoms-probe");
const CODE_MAX_TOKENS = 16_000;
const CODE_TIMEOUT_MS = 240_000;
const JSON_MAX_TOKENS = 1_500;
const JSON_TIMEOUT_MS = 60_000;
const RETRY_DELAYS_MS = [5_000, 15_000];
const JSON_RUNS = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 最小接口封装 ----------

async function post({ system, prompt, maxTokens, stream, timeoutMs, thinking }) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        accept: stream ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: prompt }],
        ...(stream ? { stream: true } : {}),
        ...(thinking ? { thinking: { type: thinking } } : {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const error = new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      error.status = res.status;
      throw error;
    }
    if (!stream) {
      const body = await res.json();
      const text = (body.content || [])
        .map((b) => (typeof b.text === "string" ? b.text : ""))
        .join("");
      return {
        text,
        inputTokens: body.usage?.input_tokens ?? 0,
        outputTokens: body.usage?.output_tokens ?? 0,
        firstTextMs: null,
        thinkingChars: 0,
        elapsedMs: Date.now() - started,
        stopReason: body.stop_reason ?? null,
      };
    }

    // SSE：按空行切事件，data 行 JSON 解析
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let thinkingChars = 0;
    let firstTextMs = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason = null;
    const handle = (block) => {
      const dataLines = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart());
      if (!dataLines.length) return;
      let data;
      try {
        data = JSON.parse(dataLines.join("\n"));
      } catch {
        return;
      }
      if (data.type === "message_start") inputTokens = data.message?.usage?.input_tokens ?? 0;
      else if (data.type === "content_block_delta") {
        const piece = data.delta?.text;
        if (typeof piece === "string" && piece.length) {
          if (firstTextMs === null) firstTextMs = Date.now() - started;
          text += piece;
        }
        if (typeof data.delta?.thinking === "string") thinkingChars += data.delta.thinking.length;
      } else if (data.type === "message_delta") {
        inputTokens = data.usage?.input_tokens ?? inputTokens;
        outputTokens = data.usage?.output_tokens ?? outputTokens;
        stopReason = data.delta?.stop_reason ?? stopReason;
      } else if (data.type === "error") {
        throw new Error(`流里报错 ${data.error?.type}: ${data.error?.message}`);
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        handle(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
      }
    }
    if (buffer.trim()) handle(buffer);
    return { text, inputTokens, outputTokens, firstTextMs, thinkingChars, elapsedMs: Date.now() - started, stopReason };
  } finally {
    clearTimeout(timer);
  }
}

/** 网络错误、429、5xx 重试两次；超时和业务错误直接失败 */
async function withRetry(label, makeCall) {
  for (let attempt = 0; ; attempt++) {
    try {
      return { ok: true, ...(await makeCall()) };
    } catch (e) {
      const retryable = e.status === 429 || e.status >= 500 || e.name === "TypeError";
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) {
        const reason = e.name === "AbortError" || e.name === "TimeoutError" ? "超时" : e.message || String(e);
        console.error(`  [${label}] 第 ${attempt + 1} 次失败：${reason}`);
        return { ok: false, reason, retries: attempt };
      }
      console.error(`  [${label}] 第 ${attempt + 1} 次失败：${e.message}，${RETRY_DELAYS_MS[attempt] / 1000} 秒后重试`);
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}

// ---------- A. 代码生成 ----------

const IDEAS = [
  { id: "todo", name: "待办清单", brief: "可以添加待办、勾选完成、删除，用浏览器本地存储保存，顶部显示还剩几条没做完" },
  { id: "habit", name: "习惯打卡", brief: "列出几个习惯，每天点一下打卡，显示连续坚持的天数，用浏览器本地存储保存" },
  { id: "pomodoro", name: "番茄钟", brief: "25 分钟倒计时，开始、暂停、重置，结束时提醒休息，记录今天完成了几个" },
  { id: "countdown", name: "倒计时", brief: "设定分钟数开始倒计时，显示剩余时间，结束时提醒，可以随时重置" },
  { id: "ledger", name: "记账", brief: "添加收入和支出，按类别显示，统计本月结余，用浏览器本地存储保存" },
];

/** 两种客户端配置：默认（模型先思考再回答）与关闭思考 */
const VARIANTS = [
  { key: "default", label: "默认（先思考）", thinking: undefined },
  { key: "nothink", label: "关闭思考", thinking: "disabled" },
];

const CODE_SYSTEM =
  "你是一名前端工程师。只输出一个完整的单文件 HTML 应用（以 <!DOCTYPE html> 开头，包含 <html> 和 <body>），" +
  "不要任何解释，不要 Markdown 围栏。不引用任何外部资源（脚本、样式、字体、图片全部内联）。" +
  '关键交互元素加 data-test 属性（例如 data-test="add"、data-test="input"）方便自动化测试。界面文字用中文。';

function inspectHtml(html) {
  const lower = html.toLowerCase();
  return {
    hasDocument: lower.includes("<!doctype") || lower.includes("<html"),
    hasBody: lower.includes("<body"),
    hasExternal: /(?:src|href)\s*=\s*["']https?:/i.test(html),
    hasDataTest: /data-test\s*=/.test(html),
    hasFence: html.includes("```"),
    bytes: Buffer.byteLength(html, "utf8"),
  };
}

/** "一次写对"：没被 max_tokens 截断，且有文档结构、有 body、没外链、有 data-test */
function wroteItRight(call, checks) {
  return call.ok && call.stopReason !== "max_tokens" && checks.hasDocument && checks.hasBody && !checks.hasExternal && checks.hasDataTest;
}

async function probeCode() {
  // 两种配置分两批发，每批 5 个并行：实测一次发 10 个会触发账户级并发限流（HTTP 429 / code 1302）
  const results = [];
  for (const variant of VARIANTS) {
    const rows = await Promise.all(
      IDEAS.map(async (idea) => {
        const label = `${variant.label}/${idea.name}`;
        const call = await withRetry(label, () =>
          post({
            system: CODE_SYSTEM,
            prompt: `写一个「${idea.name}」小应用：${idea.brief}。`,
            maxTokens: CODE_MAX_TOKENS,
            stream: true,
            timeoutMs: CODE_TIMEOUT_MS,
            thinking: variant.thinking,
          }),
        );
        const checks = call.ok ? inspectHtml(call.text) : null;
        try {
          mkdirSync(DUMP_DIR, { recursive: true });
          writeFileSync(join(DUMP_DIR, `code-${variant.key}-${idea.id}.txt`), call.ok ? call.text : call.reason);
        } catch {
          // 导出失败不影响结果
        }
        console.log(
          `  - ${label}：${call.ok ? `${call.outputTokens} token，${(call.elapsedMs / 1000).toFixed(1)} 秒，首字 ${call.firstTextMs === null ? "-" : (call.firstTextMs / 1000).toFixed(1) + " 秒"}${call.stopReason === "max_tokens" ? "，被截断" : ""}` : `失败：${call.reason}`}`,
        );
        return { variant, idea, call, checks };
      }),
    );
    results.push(...rows);
  }
  return results;
}

// ---------- B. JSON 输出 ----------

const JSON_SYSTEM = "你是产品经理。只输出一个 JSON 对象，不要解释，不要 Markdown 围栏，不要任何多余文字。";
const JSON_PROMPT =
  "把下面的想法整理成需求规格，只输出 JSON，字段：name（字符串，应用名）、oneLiner（字符串，一句话介绍）、" +
  "audience（字符串，给谁用）、problem（字符串，解决什么问题）、features（数组，每项有 id、title、description、criterion 四个字符串字段）、" +
  "outOfScope（字符串数组）、assumptions（字符串数组）、data（字符串数组）、redesign（布尔值，这里填 false）、" +
  "summary（字符串，给不懂代码的人看的一句中文进度说明，不超过 60 个字，不要出现路径、JSON、token 等词）。\n\n" +
  "想法：一个记录每天喝水杯数的小应用，可以加减杯数，显示今天喝了几杯，用本地存储保存。";

const SPEC_FIELDS = {
  name: "string",
  oneLiner: "string",
  audience: "string",
  problem: "string",
  features: "array",
  outOfScope: "array",
  assumptions: "array",
  data: "array",
  redesign: "boolean",
  summary: "string",
};

function fieldsOk(obj) {
  return (
    !!obj &&
    typeof obj === "object" &&
    !Array.isArray(obj) &&
    Object.entries(SPEC_FIELDS).every(([k, t]) => {
      const v = obj[k];
      if (t === "array") return Array.isArray(v);
      if (t === "boolean") return typeof v === "boolean";
      return typeof v === "string";
    })
  );
}

/** 宽容提取：取第一个配平的 { … } */
function tolerantExtract(text) {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // 继续扫描
  }
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          start = -1;
        }
      }
    }
  }
  return null;
}

const plainSummary = (s) =>
  typeof s === "string" &&
  s.trim().length > 0 &&
  [...s.trim()].length <= 60 &&
  !/\/|\.md|\.json|\.ts|\.tsx|\.js|\.html|```|`|plan\s+confirmed|json|token|schema|prompt|workspace|提示词/i.test(s);

async function probeJson() {
  console.log(`\nB. JSON 输出：同一请求 ${JSON_RUNS} 次并行（默认配置），max_tokens=${JSON_MAX_TOKENS}，超时 ${JSON_TIMEOUT_MS / 1000} 秒`);
  const results = [];
  for (let i = 0; i < JSON_RUNS; i++) {
    const call = await withRetry(`JSON/第${i + 1}次`, () =>
      post({ system: JSON_SYSTEM, prompt: JSON_PROMPT, maxTokens: JSON_MAX_TOKENS, stream: false, timeoutMs: JSON_TIMEOUT_MS }),
    );
    const row = { run: i + 1, call };
    if (call.ok) {
      let strict = null;
      try {
        strict = JSON.parse(call.text.trim());
      } catch {
        strict = null;
      }
      const tolerant = strict ?? tolerantExtract(call.text);
      row.parsed = strict !== null;
      row.fieldsOk = fieldsOk(strict);
      row.tolerantOk = fieldsOk(tolerant);
      row.summaryPlain = plainSummary(tolerant?.summary);
      row.note = [
        row.parsed ? "" : "原文不能直接解析",
        row.parsed && !row.fieldsOk ? "缺字段或类型不对" : "",
        call.stopReason === "max_tokens" ? "被 max_tokens 截断" : "",
      ].filter(Boolean).join("；");
    }
    console.log(
      `  - 第 ${i + 1} 次：${call.ok ? `${call.outputTokens} token，${(call.elapsedMs / 1000).toFixed(1)} 秒，直接解析 ${row.parsed ? "✓" : "✗"}，字段齐全 ${row.fieldsOk ? "✓" : "✗"}` : `失败：${call.reason}`}`,
    );
    results.push(row);
  }
  return results;
}

// ---------- 写报告 ----------

const mark = (b) => (b ? "是" : "否");
const sec = (ms) => (ms === null || ms === undefined ? "-" : (ms / 1000).toFixed(1));
const round = (n) => Math.round(n * 10) / 10;
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const range = (xs) => (xs.length ? `${round(Math.min(...xs))}–${round(Math.max(...xs))}` : "-");

function render(codeResults, jsonResults) {
  const now = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  const stats = VARIANTS.map((variant) => {
    const rows = codeResults.filter((r) => r.variant.key === variant.key);
    const ok = rows.filter((r) => r.call.ok);
    return {
      variant,
      rows,
      ok,
      right: rows.filter((r) => wroteItRight(r.call, r.checks)).length,
      truncated: ok.filter((r) => r.call.stopReason === "max_tokens").length,
      fenced: ok.filter((r) => r.checks?.hasFence).length,
      external: ok.filter((r) => r.checks?.hasExternal).length,
      missingHooks: ok.filter((r) => r.checks && !r.checks.hasDataTest).length,
      tps: ok.map((r) => r.call.outputTokens / (r.call.elapsedMs / 1000)),
      slowest: ok.length ? Math.max(...ok.map((r) => r.call.elapsedMs)) / 1000 : 0,
      firstText: ok.map((r) => r.call.firstTextMs / 1000).filter((x) => Number.isFinite(x)),
      outputTokens: ok.reduce((a, r) => a + r.call.outputTokens, 0),
      inputTokens: ok.reduce((a, r) => a + r.call.inputTokens, 0),
    };
  });

  const lines = [];
  lines.push("# 模型探针结果");
  lines.push("");
  lines.push(`- 测量时间：${now}（北京时间）；模型：\`${MODEL}\`（Anthropic 兼容接口）`);
  lines.push("- 脚本：`node --env-file=…/.env.local scripts/probe.mjs`（只用 Node 内置模块）。每个请求单独调用；网络错误、429、5xx 重试两次，超时记为失败");
  lines.push("");
  lines.push("## 一、代码生成");
  lines.push("");
  lines.push(
    `${IDEAS.length} 个想法 × ${VARIANTS.length} 种客户端配置，各发一次流式请求，要求写完整的单文件 HTML 小应用。max_tokens ${CODE_MAX_TOKENS}，超时 ${CODE_TIMEOUT_MS / 1000} 秒。两种配置分两批发，每批 ${IDEAS.length} 个并行（一次发 10 个会触发账户级并发限流，HTTP 429 / code 1302）。`,
  );
  lines.push("");
  lines.push('- "首字" = 流式输出里第一个正文片段到达的时间；之前模型都在输出思考过程（thinking），用户看不到任何内容');
  lines.push('- "一次写对" = 没被 max_tokens 截断，且有 doctype 或 html 标签、有 body、没有外链、有 data-test，四项都满足');
  lines.push("");
  for (const s of stats) {
    lines.push(`### 配置：${s.variant.label}${s.variant.thinking ? `（请求体 \`thinking: { type: "${s.variant.thinking}" }\`）` : "（请求体不带 thinking 字段）"}`);
    lines.push("");
    lines.push("| 想法 | 状态 | 输出 token | 耗时（秒） | 首字（秒） | tokens/秒 | 正文大小 | doctype/html | body | 外链 | data-test | 围栏 | 一次写对 |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---|---|---|---|---|---|");
    for (const { idea, call, checks } of s.rows) {
      if (!call.ok) {
        lines.push(`| ${idea.name} | 失败：${call.reason} | - | - | - | - | - | - | - | - | - | - | 否 |`);
        continue;
      }
      lines.push(
        `| ${idea.name} | 成功${call.stopReason === "max_tokens" ? "（被截断）" : ""} | ${call.outputTokens} | ${sec(call.elapsedMs)} | ${sec(call.firstTextMs)} | ${round(call.outputTokens / (call.elapsedMs / 1000))} | ${(checks.bytes / 1024).toFixed(1)} KB | ${mark(checks.hasDocument)} | ${mark(checks.hasBody)} | ${mark(checks.hasExternal)} | ${mark(checks.hasDataTest)} | ${mark(checks.hasFence)} | ${mark(wroteItRight(call, checks))} |`,
      );
    }
    lines.push("");
    lines.push(
      `- 一次写对 **${s.right}/${IDEAS.length}**；被截断 ${s.truncated} 个；带围栏 ${s.fenced} 个；有外链 ${s.external} 个；没有 data-test ${s.missingHooks} 个`,
    );
    lines.push(
      `- 速度：平均 **${round(avg(s.tps))} tokens/秒**（${range(s.tps)}），单次耗时 ${s.ok.length ? `${(Math.min(...s.ok.map((r) => r.call.elapsedMs)) / 1000).toFixed(1)}–${s.slowest.toFixed(1)} 秒` : "-"}，首字 ${range(s.firstText)} 秒`,
    );
    lines.push(`- 消耗：输出 ${s.outputTokens} token，输入 ${s.inputTokens} token`);
    lines.push("");
  }
  const jsonOk = jsonResults.filter((r) => r.call.ok);
  const jsonPass = jsonResults.filter((r) => r.parsed && r.fieldsOk);
  const jsonTolerantPass = jsonResults.filter((r) => r.tolerantOk);
  lines.push("## 二、JSON 输出");
  lines.push("");
  lines.push(`同一个"需求规格"请求发 ${JSON_RUNS} 次（默认配置），要求只输出 JSON（10 个字段）。max_tokens ${JSON_MAX_TOKENS}，超时 ${JSON_TIMEOUT_MS / 1000} 秒。`);
  lines.push("");
  lines.push("| 次数 | 状态 | 输出 token | 耗时（秒） | 原文可 JSON.parse | 字段齐全 | 宽容提取后字段齐全 | summary 干净 | 备注 |");
  lines.push("|---|---|---:|---:|---|---|---|---|---|");
  for (const r of jsonResults) {
    if (!r.call.ok) {
      lines.push(`| ${r.run} | 失败：${r.call.reason} | - | - | - | - | - | - | |`);
      continue;
    }
    lines.push(
      `| ${r.run} | 成功 | ${r.call.outputTokens} | ${sec(r.call.elapsedMs)} | ${mark(r.parsed)} | ${mark(r.parsed && r.fieldsOk)} | ${mark(r.tolerantOk)} | ${mark(r.summaryPlain)} | ${r.note || " "} |`,
    );
  }
  lines.push("");
  lines.push(`- JSON 合格率：**${jsonPass.length}/${JSON_RUNS}**（原文能被 JSON.parse 解析且 10 个字段齐全）；宽容提取后 ${jsonTolerantPass.length}/${JSON_RUNS}`);
  lines.push(`- 消耗：输出 ${jsonOk.reduce((a, r) => a + r.call.outputTokens, 0)} token，输入 ${jsonOk.reduce((a, r) => a + r.call.inputTokens, 0)} token`);
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  lines.push(conclusions(stats, jsonResults, jsonPass, jsonTolerantPass));
  lines.push("");
  return lines.join("\n");
}

function conclusions(stats, jsonResults, jsonPass, jsonTolerantPass) {
  const [def, off] = stats;
  const fmt = (s) =>
    s.ok.length === 0
      ? `${s.variant.label}：全部失败`
      : `${s.variant.label}平均 ${round(avg(s.tps))} tokens/秒、首字 ${range(s.firstText)} 秒、最慢 ${s.slowest.toFixed(0)} 秒`;
  const speed =
    `- 速度：${fmt(def)}；${fmt(off)}。` +
    (off.ok.length && off.firstText.length && def.firstText.length && Math.max(...off.firstText) < Math.min(...def.firstText)
      ? "默认模式下模型先思考一两分钟才出第一个字，流式期间用户一直看不到内容；关闭思考后首字只要几秒，写代码的阶段建议关闭思考。"
      : "");
  const right =
    `- 一次写对：默认 ${def.right}/${IDEAS.length}（截断 ${def.truncated}、围栏 ${def.fenced}、缺 data-test ${def.missingHooks}），关闭思考 ${off.right}/${IDEAS.length}（截断 ${off.truncated}、围栏 ${off.fenced}、缺 data-test ${off.missingHooks}）。` +
    ((def.truncated + off.truncated) > 0 ? "思考过程会吃掉 max_tokens，16000 不够用；" : "") +
    ((def.fenced + off.fenced) > 0 ? "带围栏的输出解析时必须先去围栏；" : "") +
    ((def.external + off.external + def.missingHooks + off.missingHooks) > 0
      ? "外链和缺 data-test 正是静态检查要拦的，进了打回就能补。"
      : "两种配置都没有外链、都带了 data-test，静态检查不会因为这两项打回。");
  const summaryBad = jsonResults.filter((r) => r.call.ok && r.tolerantOk && !r.summaryPlain).length;
  const jsonBroken = jsonResults.filter((r) => r.call.ok && !r.tolerantOk).length;
  const json =
    `- JSON：${jsonPass.length}/${jsonResults.length} 原文直接可解析且字段齐全` +
    (jsonPass.length === jsonResults.length
      ? "，很稳定"
      : jsonTolerantPass.length === jsonResults.length
        ? `，${jsonTolerantPass.length - jsonPass.length} 个只是裹了说明文字，宽容提取就能拿到`
        : `，宽容提取后也只有 ${jsonTolerantPass.length}/${jsonResults.length}，${jsonBroken} 个被 max_tokens 截断或解析失败，修正一次的重试是必要的`) +
    (summaryBad ? `；${summaryBad} 个 summary 不够干净（含路径或术语），需要兜底文案。` : "；能解析的 summary 字段都干净。");
  return [speed, right, json].join("\n");
}

// ---------- 主流程 ----------

console.log(`A. 代码生成：${IDEAS.length} 个想法 × ${VARIANTS.length} 种配置，分两批各 ${IDEAS.length} 个并行，max_tokens=${CODE_MAX_TOKENS}，超时 ${CODE_TIMEOUT_MS / 1000} 秒`);
const codeResults = await probeCode();
const jsonResults = await probeJson();
const md = render(codeResults, jsonResults);
writeFileSync(RESULT_FILE, md);
console.log(`\n结果已写入 ${fileURLToPath(RESULT_FILE)}`);
console.log(`生成的 HTML 原文导出在 ${DUMP_DIR}`);
