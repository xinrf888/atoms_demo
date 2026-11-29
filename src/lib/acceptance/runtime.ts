/**
 * 沙箱运行时（docs/architecture.md 5.4、5.5）。
 *
 * 平台把这段纯 JS 注入到生成的应用文档里（所有应用脚本之前）。它做四件事：
 *   1. 存储垫片：用内存实现替换 window.localStorage / window.sessionStorage，写入时通知父页面
 *   2. 补齐 crypto.randomUUID
 *   3. 错误捕获：未捕获异常、unhandledrejection、console.error 转发给父页面
 *   4. 验收执行器：按父页面发来的 test.run 执行一条检查，回传 test.result
 *
 * 约束：ES2018、IIFE、无 import、不依赖任何库。代码放在 String.raw 里，
 * 所以反斜杠原样保留；但代码里不能出现反引号和 "${"。
 */

const RUNTIME_SOURCE = String.raw`
(function () {
  "use strict";
  if (window.__OPENLINE_RUNTIME__) return;

  var SOURCE = "openline";

  /** 等待时间。测试可以通过 window.__OPENLINE_RUNTIME_CONFIG__ 调短，生产用默认值 */
  var CFG = { pollMs: 50, elementTimeoutMs: 3000, assertTimeoutMs: 2000, stepPauseMs: 250, maxWaitMs: 2000 };
  var userCfg = window.__OPENLINE_RUNTIME_CONFIG__;
  if (userCfg && typeof userCfg === "object") {
    Object.keys(CFG).forEach(function (k) {
      var v = userCfg[k];
      if (typeof v === "number" && isFinite(v) && v >= 0) CFG[k] = v;
    });
  }

  function post(type, payload) {
    var msg = { source: SOURCE, type: type };
    if (payload) Object.keys(payload).forEach(function (k) { msg[k] = payload[k]; });
    try { parent.postMessage(msg, "*"); } catch (e) { /* 父页面不在了，只能丢弃 */ }
  }

  function defineWindowProperty(name, value) {
    try {
      Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value: value });
      return true;
    } catch (e) {
      try { window[name] = value; return window[name] === value; } catch (e2) { return false; }
    }
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function errorText(err) {
    if (err === undefined || err === null) return "";
    if (typeof err === "object" && typeof err.message === "string" && err.message) return err.message;
    return String(err);
  }

  // ---------- 1. 存储垫片 ----------
  function makeStorage(initial, notify) {
    var map = new Map();
    if (initial && typeof initial === "object") {
      Object.keys(initial).forEach(function (k) {
        var v = initial[k];
        if (v !== undefined && v !== null) map.set(k, String(v));
      });
    }
    function emit(op, key, value) {
      if (notify) post("storage.op", { op: op, key: key, value: value });
    }
    return {
      get length() { return map.size; },
      key: function (i) {
        var n = Number(i);
        if (n !== n || n < 0 || n >= map.size) return null;
        return Array.from(map.keys())[Math.floor(n)];
      },
      getItem: function (k) {
        var key = String(k);
        return map.has(key) ? map.get(key) : null;
      },
      setItem: function (k, v) {
        var key = String(k);
        var val = String(v);
        map.set(key, val);
        emit("set", key, val);
      },
      removeItem: function (k) {
        var key = String(k);
        if (map.delete(key)) emit("remove", key, null);
      },
      clear: function () {
        if (map.size === 0) return;
        map.clear();
        emit("clear", null, null);
      },
    };
  }
  defineWindowProperty("localStorage", makeStorage(window.__OPENLINE_SEED__, true));
  defineWindowProperty("sessionStorage", makeStorage(null, false));

  // ---------- 2. 补齐 randomUUID ----------
  (function () {
    var c = window.crypto;
    if (!c || typeof c !== "object") {
      c = {};
      if (!defineWindowProperty("crypto", c)) return;
    }
    if (typeof c.randomUUID === "function") return;
    function uuid() {
      var bytes = new Array(16);
      var i;
      if (typeof c.getRandomValues === "function") {
        var arr = new Uint8Array(16);
        c.getRandomValues(arr);
        for (i = 0; i < 16; i++) bytes[i] = arr[i];
      } else {
        for (i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      var hex = [];
      for (i = 0; i < 16; i++) hex.push((bytes[i] + 256).toString(16).slice(1));
      return hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-" + hex.slice(6, 8).join("") + "-" +
        hex.slice(8, 10).join("") + "-" + hex.slice(10, 16).join("");
    }
    try {
      Object.defineProperty(c, "randomUUID", { configurable: true, writable: true, value: uuid });
    } catch (e) {
      try { c.randomUUID = uuid; } catch (e2) { /* 只读环境就算了 */ }
    }
  })();

  // ---------- 3. 错误捕获 ----------
  /** 检查执行期间收集到的错误信息；不在检查期间时为 null */
  var currentErrors = null;

  function reportError(message) {
    var msg = message === undefined || message === null ? "" : String(message);
    if (currentErrors) currentErrors.push(msg);
    post("runtime.error", { message: msg });
  }

  function isErrorLike(a) {
    return a !== null && typeof a === "object" && typeof a.message === "string" && typeof a.stack === "string";
  }
  function formatArg(a) {
    if (a instanceof Error || isErrorLike(a)) return errorText(a);
    if (typeof a === "string") return a;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }

  // 用捕获阶段：监听器里抛出的异常在有些环境里派发在元素上而不是 window 上
  window.addEventListener("error", function (e) {
    var msg = e && e.message !== undefined ? String(e.message) : "";
    if (!msg && e && e.error) msg = errorText(e.error);
    if (!msg) return; // 资源加载失败的 error 事件没有 message，不算异常
    reportError(msg);
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    reportError(errorText(e && e.reason));
  });
  if (window.console && typeof console.error === "function") {
    var originalError = console.error;
    console.error = function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) parts.push(formatArg(arguments[i]));
      reportError(parts.join(" "));
      if (typeof originalError === "function") return originalError.apply(console, arguments);
    };
  }

  // ---------- 4. 验收执行器 ----------
  function failure(kind, step, target, expected, actual, message) {
    return { isFailure: true, step: step || "", kind: kind, target: target || "", expected: expected || "", actual: actual || "", message: message };
  }
  function cleanFailure(f) {
    return { step: f.step, kind: f.kind, target: f.target, expected: f.expected, actual: f.actual, message: f.message };
  }

  // 可见性：display / visibility / hidden 任一成立（含祖先）即不可见。
  // 有排版引擎时再要求元素有客户端矩形；jsdom 这类没有排版的环境自动退化为只看样式。
  var layoutKnown = false;
  var hasLayout = false;
  function layoutAvailable() {
    if (!layoutKnown) {
      try {
        hasLayout = typeof document.documentElement.getClientRects === "function" &&
          document.documentElement.getClientRects().length > 0;
      } catch (e) { hasLayout = false; }
      layoutKnown = true;
    }
    return hasLayout;
  }
  function isHiddenByStyle(el) {
    var node = el;
    while (node && node.nodeType === 1) {
      if (node.hidden) return true;
      var cs = getComputedStyle(node);
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse")) return true;
      node = node.parentNode;
    }
    return false;
  }
  function isVisible(el) {
    if (!el || el.nodeType !== 1 || isHiddenByStyle(el)) return false;
    if (layoutAvailable() && typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
    return true;
  }

  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
  function normalizeText(t) {
    return String(t == null ? "" : t).replace(/\s+/g, " ").trim();
  }
  function textOf(el) {
    return normalizeText(typeof el.innerText === "string" ? el.innerText : el.textContent);
  }

  /** 可见文字包含 text 的所有元素 */
  function textCandidates(text) {
    var all = document.body ? document.body.querySelectorAll("*") : [];
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (SKIP_TAGS[el.tagName]) continue;
      var raw = el.textContent || "";
      if (raw.indexOf(text) === -1 || isHiddenByStyle(el)) continue;
      var t = textOf(el);
      if (t.indexOf(text) !== -1) out.push({ el: el, text: t });
    }
    return out;
  }
  /** 只保留不包含其他候选的元素（最内层） */
  function innermost(cands) {
    return cands.filter(function (c) {
      return !cands.some(function (o) { return o !== c && c.el.contains(o.el); });
    });
  }
  var CLICKABLE_TAGS = { BUTTON: 1, A: 1, LABEL: 1, SUMMARY: 1 };
  var CLICKABLE_ROLES = { button: 1, link: 1, checkbox: 1, menuitem: 1, tab: 1, option: 1 };
  /** 优先用元素本身，否则最近的按钮、链接、label、role=button 或带 onclick 的祖先 */
  function clickableFor(el) {
    var node = el;
    while (node && node.nodeType === 1 && node !== document.body) {
      if (CLICKABLE_TAGS[node.tagName]) return node;
      var role = node.getAttribute("role");
      if (role && CLICKABLE_ROLES[role]) return node;
      if (node.hasAttribute && node.hasAttribute("onclick")) return node;
      node = node.parentNode;
    }
    return el;
  }

  function matches(target) {
    var t = String(target == null ? "" : target).trim();
    if (!t) throw { code: "selector" };
    if (t.slice(0, 5) === "text=") {
      return innermost(textCandidates(t.slice(5).trim())).map(function (c) { return c.el; });
    }
    var list;
    try { list = document.querySelectorAll(t); } catch (e) { throw { code: "selector" }; }
    return Array.prototype.slice.call(list);
  }
  /** 按选择器或 text= 找一个可见元素 */
  function query(target) {
    var t = String(target == null ? "" : target).trim();
    if (t.slice(0, 5) !== "text=") {
      var list = matches(t);
      for (var i = 0; i < list.length; i++) if (isVisible(list[i])) return list[i];
      return null;
    }
    var cands = innermost(textCandidates(t.slice(5).trim()));
    var best = cands[0];
    for (var j = 1; j < cands.length; j++) if (cands[j].text.length < best.text.length) best = cands[j];
    return best ? clickableFor(best.el) : null;
  }
  /** 每 pollMs 轮询一次，最多 timeout 毫秒；返回元素或 null */
  async function findElement(target, timeout) {
    var deadline = Date.now() + timeout;
    do {
      try {
        var el = query(target);
        if (el) return el;
      } catch (e) {
        if (e && e.code === "selector") throw failure("action", "", String(target), "", "", "选择器不合法：" + target);
        throw e;
      }
      await sleep(CFG.pollMs);
    } while (Date.now() < deadline);
    return null;
  }

  function stepLabel(step) {
    var a = step.action;
    if (a === "click") return "click " + step.target;
    if (a === "type") return "type " + step.target + " " + JSON.stringify(step.value == null ? "" : String(step.value));
    if (a === "press") return "press " + step.value + (step.target ? " on " + step.target : "");
    if (a === "wait") return "wait " + step.value + "ms";
    return String(a);
  }
  function assertLabel(a) {
    return "expect " + a.assert + " " + a.target + (a.value === undefined ? "" : " " + JSON.stringify(a.value));
  }
  function expectedText(a) {
    if (a.assert === "count" || a.assert === "text" || a.assert === "value") return a.value == null ? "" : String(a.value);
    if (a.assert === "checked") return a.value ? "选中" : "未选中";
    if (a.assert === "visible") return "可见";
    return "不存在或不可见";
  }
  function expectedWord(a) {
    if (a.assert === "text" || a.assert === "value") return "包含 ";
    if (a.assert === "count") return "数量 ";
    return "";
  }

  var HIGHLIGHT_MS = 400;
  /** 滚动到可见并描边（临时样式） */
  function highlight(el) {
    if (!el || el === document.body) return;
    try {
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    } catch (e) { /* 不支持就算了 */ }
    var prevOutline = el.style.outline;
    var prevOffset = el.style.outlineOffset;
    try {
      el.style.outline = "2px solid #7c6bff";
      el.style.outlineOffset = "2px";
    } catch (e) { return; }
    setTimeout(function () {
      try {
        el.style.outline = prevOutline;
        el.style.outlineOffset = prevOffset;
      } catch (e2) { /* 元素可能已经没了 */ }
    }, HIGHLIGHT_MS);
  }

  function click(el) {
    try { if (typeof el.focus === "function") el.focus(); } catch (e) { /* 不可聚焦 */ }
    if (typeof el.click === "function") {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    }
  }

  var TEXT_INPUTS = ["text", "search", "email", "url", "tel", "password", "number", "range", "date", "time", "datetime-local", "month", "week", "color", "hidden"];
  function isEditable(el) {
    var tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") return TEXT_INPUTS.indexOf((el.getAttribute("type") || "text").toLowerCase()) !== -1;
    if (el.isContentEditable === true) return true;
    for (var node = el; node && node.nodeType === 1; node = node.parentNode) {
      var ce = node.getAttribute && node.getAttribute("contenteditable");
      if (ce && ce !== "false") return true;
    }
    return false;
  }
  /** label 就转到它关联的控件 */
  function inputFor(el) {
    if (el.tagName === "LABEL") {
      var id = el.getAttribute("for");
      var ctl = (id && document.getElementById(id)) || el.querySelector("input, textarea, select");
      if (ctl) return ctl;
    }
    return el;
  }
  function valueSetter(el) {
    var proto = Object.getPrototypeOf(el);
    while (proto) {
      var d = Object.getOwnPropertyDescriptor(proto, "value");
      if (d && typeof d.set === "function") return d.set;
      proto = Object.getPrototypeOf(proto);
    }
    return null;
  }
  function typeInto(el, value, label, target) {
    el = inputFor(el);
    if (!isEditable(el)) {
      throw failure("action", label, target, "", "", "目标不是可输入的元素：<" + String(el.tagName).toLowerCase() + ">");
    }
    try { el.focus(); } catch (e) { /* 不可聚焦 */ }
    var str = value == null ? "" : String(value);
    if (el.tagName === "SELECT") {
      var options = el.options || [];
      var found = false;
      for (var i = 0; i < options.length; i++) if (options[i].value === str) found = true;
      if (!found) throw failure("action", label, target, str, el.value, "下拉框里没有这个选项：" + str);
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
      var set = valueSetter(el);
      if (set) set.call(el, str);
      else el.value = str;
    } else {
      el.textContent = str;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  var KEYS = {
    enter: { key: "Enter", code: "Enter", keyCode: 13 },
    tab: { key: "Tab", code: "Tab", keyCode: 9 },
    escape: { key: "Escape", code: "Escape", keyCode: 27 },
    esc: { key: "Escape", code: "Escape", keyCode: 27 },
    backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
    delete: { key: "Delete", code: "Delete", keyCode: 46 },
    arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    home: { key: "Home", code: "Home", keyCode: 36 },
    end: { key: "End", code: "End", keyCode: 35 },
    pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
    pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
    space: { key: " ", code: "Space", keyCode: 32 },
  };
  function keyInfo(value) {
    var name = value == null ? "" : String(value);
    var info = KEYS[name.toLowerCase()];
    if (info) return info;
    if (name.length === 1) return { key: name, code: "Key" + name.toUpperCase(), keyCode: name.toUpperCase().charCodeAt(0) };
    return { key: name, code: name, keyCode: 0 };
  }
  function press(el, value) {
    el = inputFor(el);
    try { if (typeof el.focus === "function" && el !== document.body) el.focus(); } catch (e) { /* 不可聚焦 */ }
    var info = keyInfo(value);
    var init = { key: info.key, code: info.code, keyCode: info.keyCode, which: info.keyCode, bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  async function doStep(step) {
    var a = step && step.action;
    if (a === "wait") {
      var ms = Number(step.value) || 0;
      await sleep(Math.min(Math.max(ms, 0), CFG.maxWaitMs));
      return;
    }
    if (a !== "click" && a !== "type" && a !== "press") {
      throw failure("action", String(a), step && step.target, "", "", "未知动作：" + a);
    }
    var label = stepLabel(step);
    var el;
    if (a === "press" && !step.target) {
      el = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
    } else {
      el = await findElement(step.target, CFG.elementTimeoutMs);
      if (!el) {
        throw failure("action", label, step.target, "元素可见", "找不到元素",
          "等待 " + CFG.elementTimeoutMs + " 毫秒后仍找不到可见的元素：" + step.target);
      }
    }
    highlight(el);
    if (a === "click") click(el);
    else if (a === "type") typeInto(el, step.value, label, step.target);
    else press(el, step.value);
  }

  function fieldValue(el) {
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return el.value == null ? "" : String(el.value);
    return textOf(el);
  }
  function isChecked(el) {
    if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) return el.checked === true;
    if (el.getAttribute && el.getAttribute("role") === "checkbox") return el.getAttribute("aria-checked") === "true";
    return false;
  }
  /** @returns {{ ok: boolean, actual: string }} */
  function evalAssertion(a) {
    var kind = a.assert;
    var els = matches(a.target);
    var visible = els.filter(isVisible);
    var first = visible[0] || els[0] || null;
    if (kind === "count") {
      var n = els.length;
      var m = /^(\d+)$/.exec(String(a.value).trim());
      var gte = /^>=\s*(\d+)$/.exec(String(a.value).trim());
      var ok = m ? n === Number(m[1]) : gte ? n >= Number(gte[1]) : false;
      return { ok: ok, actual: String(n) };
    }
    if (kind === "absent") {
      return visible.length === 0 ? { ok: true, actual: "不存在或不可见" } : { ok: false, actual: "存在且可见" };
    }
    if (kind === "visible") {
      return visible.length > 0 ? { ok: true, actual: "可见" } : { ok: false, actual: els.length ? "不可见" : "找不到元素" };
    }
    if (!first) return { ok: false, actual: "找不到元素" };
    var i;
    if (kind === "text") {
      var want = a.value == null ? "" : String(a.value);
      for (i = 0; i < visible.length; i++) if (textOf(visible[i]).indexOf(want) !== -1) return { ok: true, actual: textOf(visible[i]) };
      return { ok: false, actual: textOf(first) };
    }
    if (kind === "value") {
      var wantV = a.value == null ? "" : String(a.value);
      for (i = 0; i < visible.length; i++) if (fieldValue(visible[i]).indexOf(wantV) !== -1) return { ok: true, actual: fieldValue(visible[i]) };
      return { ok: false, actual: fieldValue(first) };
    }
    if (kind === "checked") {
      var wantC = a.value === true;
      for (i = 0; i < visible.length; i++) if (isChecked(visible[i]) === wantC) return { ok: true, actual: wantC ? "选中" : "未选中" };
      return { ok: false, actual: isChecked(first) ? "选中" : "未选中" };
    }
    return { ok: false, actual: "未知断言：" + kind };
  }
  /** 失败时重试到超时才算失败 */
  async function doAssertion(a) {
    var deadline = Date.now() + CFG.assertTimeoutMs;
    var last;
    do {
      last = evalAssertion(a);
      if (last.ok) return;
      await sleep(CFG.pollMs);
    } while (Date.now() < deadline);
    var msg = last.actual.indexOf("未知断言") === 0 ? last.actual :
      "断言不成立：" + assertLabel(a) + "，期望" + expectedWord(a) + expectedText(a) + "，实际 " + last.actual;
    throw failure("assertion", assertLabel(a), a.target, expectedText(a), last.actual, msg);
  }

  var running = false;
  function busyResult(check) {
    return { id: check ? check.id : null, title: check && typeof check.title === "string" ? check.title : "", status: "error", durationMs: 0,
      failure: cleanFailure(failure("runtime", "runtime", "", "", "", "运行时正忙：上一条检查还没结束")) };
  }

  /** 执行一条检查。通过当且仅当所有动作成功、所有断言成立、期间没有未捕获的异常 */
  async function runCheck(check) {
    if (running) return busyResult(check);
    running = true;
    try {
      return await executeCheck(check);
    } finally {
      running = false;
    }
  }

  async function executeCheck(check) {
    var started = Date.now();
    var result = { id: check ? check.id : null, title: check && typeof check.title === "string" ? check.title : "", status: "passed", durationMs: 0 };
    var errors = [];
    var stepFailure = null;
    currentErrors = errors;
    try {
      var steps = check && Array.isArray(check.steps) ? check.steps : [];
      for (var i = 0; i < steps.length; i++) {
        await doStep(steps[i]);
        if (steps[i].action !== "wait") await sleep(CFG.stepPauseMs);
      }
      var expects = check && Array.isArray(check.expect) ? check.expect : [];
      for (var j = 0; j < expects.length; j++) await doAssertion(expects[j]);
    } catch (err) {
      if (err && err.isFailure) stepFailure = err;
      else stepFailure = failure("runtime", "runtime", "", "", "", errorText(err));
    } finally {
      currentErrors = null;
    }
    if (errors.length) {
      result.status = "error";
      var detail = errors.join("；");
      if (stepFailure && stepFailure.kind !== "runtime") detail += "；同时：" + stepFailure.message;
      result.failure = failure("runtime", "runtime", "", "", "", "执行期间有未捕获的异常：" + detail);
    } else if (stepFailure) {
      result.status = stepFailure.kind === "runtime" ? "error" : "failed";
      result.failure = stepFailure;
    }
    if (result.failure) result.failure = cleanFailure(result.failure);
    result.durationMs = Date.now() - started;
    return result;
  }

  window.addEventListener("message", function (e) {
    var d = e && e.data;
    if (!d || typeof d !== "object" || d.source !== SOURCE || d.type !== "test.run") return;
    var check = d.check || {};
    runCheck(check).then(function (result) {
      post("test.result", { result: result });
    }, function (err) {
      post("test.result", { result: { id: check.id, title: check.title, status: "error", durationMs: 0,
        failure: cleanFailure(failure("runtime", "runtime", "", "", "", errorText(err))) } });
    });
  });

  defineWindowProperty("__OPENLINE_RUNTIME__", { runCheck: runCheck, config: CFG });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { post("rt.ready"); }, { once: true });
  } else {
    post("rt.ready");
  }
})();
`;

/** 平台注入到生成应用里的运行时代码（ES2018、IIFE、无 import、不依赖任何库） */
export const SANDBOX_RUNTIME_JS: string = RUNTIME_SOURCE.trim();

/** 把 JSON 放进 <script> 时不会被 "</script" 或 "<!--" 提前结束 */
function jsonForScript(data: Record<string, string>): string {
  return JSON.stringify(data ?? {})
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
}

/**
 * 放进文档 <head> 最前面的两段脚本：先是初始数据，再是运行时。
 * 两段都保证不会把 "</script" 提前当成脚本结束。
 */
export function runtimeScriptTag(seedData: Record<string, string>): string {
  const seed = jsonForScript(seedData ?? {});
  const runtime = SANDBOX_RUNTIME_JS.replace(/<\//g, "<\\/");
  return `<script>window.__OPENLINE_SEED__=${seed};</script><script>${runtime}</script>`;
}
