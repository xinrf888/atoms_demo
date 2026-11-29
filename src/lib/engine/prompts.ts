import type { ModelStage } from "@/lib/types";
import type { StageInput } from "./types";

/**
 * 每个阶段的提示词。这里是"对内指令"，只有专业档的"原始指令"会展示它；
 * 用户平时看到的是产出物自带的 summary（给不懂代码的人看的一句话）。
 */

const COMMON =
  "你是一支产品团队的成员，团队正在为一个不懂代码的用户制作网页应用。" +
  "所有给用户看的文字都用简体中文。严格按要求输出，不要输出任何多余的解释。";

export const SYSTEM: Record<ModelStage, string> = {
  spec: COMMON + " 你的角色是产品经理，负责把用户模糊的想法整理成清晰、范围适中的需求。只输出一个 JSON 对象。",
  test_plan:
    COMMON + " 你的角色是测试员，负责在工程师写代码之前定义\"怎样才算做完\"。检查必须能通过点击、输入和查看页面来验证。只输出一个 JSON 对象。",
  design: COMMON + " 你的角色是架构师，负责给工程师一份简洁、具体的实现设计。只输出一个 JSON 对象。",
  code:
    COMMON +
    " 你的角色是工程师，负责写出精致、可靠、可以直接使用的单文件网页应用。只输出一份完整的 HTML 文档，从 <!doctype html> 开始，不要用 Markdown 围栏，不要有任何说明文字。",
  fix:
    COMMON +
    " 你的角色是工程师，负责按验收意见修改应用。只输出修改后的完整 HTML 文档，从 <!doctype html> 开始，不要用 Markdown 围栏，不要有任何说明文字。",
};

const j = (v: unknown) => JSON.stringify(v, null, 1);
const block = (title: string, body: string) => (body.trim() ? `${title}：\n${body.trim()}\n` : "");

/** 验收计划要求的全部钩子名，去重 */
export function requiredHooks(input: StageInput): string[] {
  return [...new Set((input.testPlan?.checks ?? []).flatMap((c) => c.hooks ?? []))];
}

export function buildPrompt(kind: ModelStage, input: StageInput): string {
  if (kind === "spec") {
    const parts: string[] = [];
    if (input.mode === "create" && input.idea) {
      parts.push(`用户想做的东西：\n"""\n${input.idea}\n"""`);
    } else if (input.request) {
      parts.push(`用户想在现有应用上做这样的修改：\n"""\n${input.request}\n"""`);
      parts.push(block("现有应用的需求", input.spec ? j(input.spec) : ""));
    } else if (input.feedback) {
      parts.push(block("上一版需求", input.spec ? j(input.spec) : ""));
      parts.push(`用户看了之后说：\n"""\n${input.feedback}\n"""`);
    }
    if (input.mode === "create" && input.spec) parts.push(block("上一版需求", j(input.spec)));
    if (input.feedback && !parts.some((p) => p.includes(input.feedback as string))) parts.push(`用户看了之后说：\n"""\n${input.feedback}\n"""`);
    parts.push(
      "请把它整理成需求规格：\n" +
        "- name：给应用起一个简短的中文名，不超过 12 个字。\n" +
        "- oneLiner：一句话说明它是什么，不超过 30 个字。audience：给谁用。problem：解决什么问题。\n" +
        "- features：3 到 5 条核心功能，按重要程度排序，第一条是最主要的流程。每条写清 id（f1、f2…）、title、description，以及 criterion：\"怎样算做到\"，必须是在页面上直接看得出来的结果。\n" +
        "- outOfScope：这次明确不做的。assumptions：没有把握、替用户做的假设。data：这个应用需要记住哪些数据。\n" +
        "- redesign：只有当这次修改让页面的整体结构大变时才是 true，否则是 false。\n" +
        "- summary：给不懂代码的人看的一句话，不超过 40 个字，说明你整理出了什么。不要出现技术词。\n" +
        '只输出 JSON：{"name":"","oneLiner":"","audience":"","problem":"","features":[{"id":"f1","title":"","description":"","criterion":""}],"outOfScope":[],"assumptions":[],"data":[],"redesign":false,"summary":""}',
    );
    return parts.join("\n\n");
  }

  if (kind === "test_plan") {
    return (
      block("需求规格", input.spec ? j(input.spec) : "") +
      (input.mode === "update" && input.testPlan
        ? "现有的验收计划如下。请在它的基础上修改和增补：需求没变的检查保持原样（编号也不要变），新增的检查接着编号。\n" + j(input.testPlan) + "\n\n"
        : "") +
      "请为每条功能写 1 到 2 条验收检查，说明\"怎样才算做完\"：\n" +
      '- id 用 c1、c2…。title 是给不懂代码的人看的一句话，例如"能添加任务"。\n' +
      "- hooks：这条检查需要代码提供的 data-test 钩子名（英文小写，用连字符）。全部检查加起来的钩子不超过 8 个，同一种东西在各处都用同一个钩子名。\n" +
      "- 选择器一律写成 [data-test=钩子名]，可以用空格表示\"里面的\"，例如 [data-test=item] [data-test=toggle]。\n" +
      '- steps 是操作，按顺序执行：{"action":"type","target":"[data-test=input]","value":"买牛奶"}、{"action":"click","target":"[data-test=add]"}、{"action":"press","target":"[data-test=input]","value":"Enter"}、{"action":"wait","value":300}。\n' +
      '- expect 是断言，至少一条：{"assert":"count","target":"[data-test=item]","value":">=1"}（value 写 "1" 或 ">=1"）、{"assert":"text","target":"[data-test=item]","value":"买牛奶"}、{"assert":"value",…}、{"assert":"visible","target":…}、{"assert":"absent","target":…}、{"assert":"checked","target":…,"value":true}。\n' +
      "- 检查从上到下连续执行，后面的检查可以依赖前面操作留下的状态。需要从干净状态开始时，给那条检查加 \"fresh\": true。\n" +
      "- 不要依赖页面刚加载时的示例数据的具体内容；要验证显示，就先自己输入。\n" +
      '- summary：给不懂代码的人看的一句话，不超过 40 个字。\n' +
      '只输出 JSON：{"checks":[{"id":"c1","title":"","hooks":[],"steps":[],"expect":[]}],"summary":""}'
    );
  }

  if (kind === "design") {
    return (
      block("需求规格", input.spec ? j(input.spec) : "") +
      block("验收计划", input.testPlan ? j(input.testPlan) : "") +
      (input.mode === "update" && input.design ? "在现有设计的基础上修改：\n" + j(input.design) + "\n\n" : "") +
      "请写一份简洁、具体的实现设计，让工程师照着就能做出好看好用的页面：\n" +
      "- layout：页面从上到下分成哪几块。components：有哪些区域或组件，各自的作用。dataModel：要记住的数据长什么样。interactions：关键交互是怎么进行的。\n" +
      "- style：视觉风格。palette 写具体的配色（给出颜色值和用在哪里），font 用系统自带的字体，mood 用几个词描述气质。要有设计感、有记忆点，避免千篇一律的模板感。\n" +
      "- decisions：2 到 4 条关键决策，每条写 title、choice（选了什么）、rationale（为什么）、rejected（没有选的做法）。\n" +
      '- summary：给不懂代码的人看的一句话，不超过 40 个字。\n' +
      '只输出 JSON：{"layout":[],"components":[{"name":"","purpose":""}],"dataModel":[{"entity":"","fields":""}],"interactions":[],"style":{"palette":"","font":"","mood":""},"decisions":[{"title":"","choice":"","rationale":"","rejected":""}],"summary":""}'
    );
  }

  const hooks = requiredHooks(input);
  const failed = (input.report?.checks ?? []).filter((c) => c.status !== "passed");
  const parts = [
    block("需求规格", input.spec ? j(input.spec) : ""),
    block("验收计划", input.testPlan ? j(input.testPlan) : ""),
    block("设计说明", input.design ? j(input.design) : ""),
  ];
  if (input.request) parts.push(`用户的修改要求：\n"""\n${input.request}\n"""`);
  if (input.appHtml) parts.push("现有代码：\n" + input.appHtml);
  if (kind === "fix") {
    parts.push(
      "上一次验收没有通过，失败的检查如下：\n" +
        j(failed.map((c) => ({ id: c.id, title: c.title, 失败在哪: c.failure?.step, 期望: c.failure?.expected, 实际: c.failure?.actual, 说明: c.failure?.message }))) +
        (input.report?.runtimeErrors.length ? "\n页面运行时报告的错误：\n" + j(input.report.runtimeErrors) : "") +
        "\n请找出原因并修好它，让上面每一条检查都能通过。只改和失败有关的地方，其他部分保持不变。",
    );
  }
  parts.push(
    "请写一个完整的、打开就能用的单页应用。必须遵守：\n" +
      "1. 输出一份完整的 HTML 文档，CSS 和 JS 全部写在文档里，不引用任何外部资源：没有 CDN、外部字体、外部图片。\n" +
      "2. 界面文字全部是简体中文。视觉按设计说明来做，精致、有设计感。\n" +
      "3. 数据用 window.localStorage 保存；第一次打开时放入 2 到 3 条示例数据（已经有数据时不要覆盖）。\n" +
      "4.【最重要，先看这一条】下面列出的每一个钩子都必须出现在页面里，写成 data-test=\"钩子名\"，并且加在验收计划里被操作、被查看的那个元素上：" +
      (hooks.length ? hooks.map((h) => `[data-test=${h}]`).join("、") : "（验收计划里没有要求）") +
      "。不要用 id、class 或别的属性代替 data-test。例如任务列表里的每一项写成 <li data-test=\"item\">，里面的勾选按钮写成 <button data-test=\"toggle\">。" +
      "写完之后逐个核对这份清单，缺任何一个都算没完成；并且保证验收计划里的每一步操作和每一条断言在页面上都成立。" +
      "5. 页面加载后立即可用。不要使用需要联网或需要 HTTPS 的接口。\n" +
      "6. 代码控制在 600 行以内。",
  );
  return parts.join("\n\n");
}

// ---------- 补钩子（代码阶段的内部步骤，用户看不到） ----------

/** 补钩子用的系统提示词：还是工程师的角色，但只做"补 data-test 属性"这一件事 */
export const HOOK_FILL_SYSTEM =
  COMMON + " 你的角色是工程师，正在给刚写好的页面补上验收需要的 data-test 属性。严格按要求输出，不要输出任何多余的解释。";

const hookList = (missing: string[]) => missing.map((h) => `[data-test=${h}]`).join("、");

/** 开头一段：缺哪些钩子、验收计划里哪些检查用到它们（checks 是调用方序列化好的 JSON） */
function hookFillHead(missing: string[], checks: string): string {
  return (
    "下面是一份 HTML 文档，以及验收计划要求、但文档里还没有的 data-test 钩子名。\n" +
    `缺少的钩子：${hookList(missing)}\n\n` +
    `验收计划里用到这些钩子的检查（帮你判断该加在哪个元素上）：\n${checks}\n\n`
  );
}

/** 实测漏掉的钩子多半在脚本里动态生成的元素上（列表项、卡片），而且必须写成字面形式才能过静态检查 */
const DYNAMIC_HINT =
  "- 元素如果是脚本里动态生成的（例如用模板字符串拼出来的 <li>、卡片），就改脚本里生成它的那段标签，在里面直接写 data-test=\"钩子名\"。" +
  "- 必须写成 data-test=\"钩子名\" 这个字面形式，让它在源码里能直接搜到；不要用 setAttribute、dataset 或 class 代替。";

/** 第一次尝试：只输出一组 find / replace 补丁 */
export function buildHookPatchPrompt(html: string, missing: string[], checks: string): string {
  return (
    hookFillHead(missing, checks) +
    '任务：给每个缺少的钩子挑一个最合适的元素（检查里被操作或查看的那个），把 data-test="钩子名" 加到它的开始标签上。\n' +
    DYNAMIC_HINT +
    '\n只输出一个 JSON 数组，每一项是 {"find":"…","replace":"…"}，数组不能为空：\n' +
    "- find：从文档里逐字复制的一段文字，必须能在文档里原样找到。写那个元素的开始标签，例如 <button id=\"add\">；" +
    "如果这段文字在文档里出现多次，就多带前后几个字符让它只出现一次（平台只替换第一处）。\n" +
    "- replace：把 find 原样抄一遍，只在这个开始标签里加上 data-test=\"钩子名\"，其他一个字符都不要改，不要改 id、class 或其他已有属性。\n" +
    "- 每个缺少的钩子至少对应一项；一个元素只加一个 data-test。\n" +
    `- 示例：${JSON.stringify([{ find: '<button class="add">', replace: '<button class="add" data-test="add">' }])}\n` +
    "只输出 JSON 数组本身，不要解释，不要 Markdown 围栏。\n\n" +
    "HTML 文档：\n" +
    html +
    `\n\n现在输出 JSON 数组：给 ${hookList(missing)} 各补上 data-test。`
  );
}

/** 第二次尝试：输出加了属性的完整 HTML */
export function buildHookRewritePrompt(html: string, missing: string[], checks: string): string {
  return (
    hookFillHead(missing, checks) +
    '任务：把缺少的 data-test="钩子名" 加到合适的元素上（检查里被操作或查看的那个；一个元素只加一个），然后输出修改后的完整 HTML 文档。\n' +
    "- 元素如果是脚本里动态生成的，就改脚本里生成它的那段标签，直接写 data-test=\"钩子名\"。\n" +
    "- 如果脚本里是用 setAttribute('data-test', '钩子名') 或 dataset.test 设置的，静态检查认不出来：请改成用模板字符串或 innerHTML 生成这个元素，让 data-test=\"钩子名\" 以字面形式出现在源码里；其他逻辑保持不变。\n" +
    "除了加这几个属性，其他任何一个字符都不要改：不要重排、不要重新格式化、不要删减或补充任何内容。" +
    "从 <!doctype html> 开始输出，不要 Markdown 围栏，不要任何说明文字。\n\n" +
    "HTML 文档：\n" +
    html +
    `\n\n现在输出修改后的完整 HTML 文档，务必给 ${hookList(missing)} 各加上 data-test。`
  );
}
