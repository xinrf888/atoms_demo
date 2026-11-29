/**
 * 摘要规则：简洁档只渲染 summary，它必须能让不懂代码的人看懂（Global Constraints）。
 */
import type { ModelStage } from "@/lib/types";

/** 模型没写出合格摘要时，按阶段用这里的兜底文案 */
export const FallbackSummary: Record<ModelStage, string> = {
  spec: "产品经理已经把你的想法整理成了需求",
  test_plan: "测试员写好了验收清单，等会儿逐条检查",
  design: "架构师定好了页面长什么样、数据怎么存",
  code: "工程师已经把应用写出来了",
  fix: "工程师已经按验收意见改好了应用",
};

export const MAX_SUMMARY_CHARS = 60;

/** 以 / 或 ./ 或 ~/ 开头的路径、斜杠命令；Windows 盘符路径；不含扩展名的多级路径；网址 */
const PATH_RE =
  /(?:^|[\s（(【[{"'“‘=:；，。])(?:~|\.{1,2})?\/[^\s/]|\b[a-zA-Z]:\\|\b[a-zA-Z_][\w.-]*(?:\/[a-zA-Z_][\w.-]*)+|https?:\/\/|\bwww\./;
/** 文件扩展名 */
const EXTENSION_RE =
  /\.(?:md|markdown|jsonl?|jsx?|tsx?|mjs|cjs|html?|css|scss|xml|ya?ml|txt|csv|sql|sh|bash|ps1|env|lock|png|jpe?g|gif|svg|webp|ico|pdf|toml|ini|log)\b/i;
/** 不该出现在给普通用户看的摘要里的词（不区分大小写） */
const JARGON_RE = /plan\s+confirmed|json|tokens?|schem[ae]s?|prompts?|workspace|提示词/i;
/** 代码围栏、行内代码、HTML 标签 */
const CODE_RE = /```|`|<\/?[a-zA-Z][\w-]*>/;

/** 判断一段摘要能不能给不懂代码的人看 */
export function isPlainSummary(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if ([...trimmed].length > MAX_SUMMARY_CHARS) return false;
  if (PATH_RE.test(trimmed) || EXTENSION_RE.test(trimmed) || JARGON_RE.test(trimmed) || CODE_RE.test(trimmed)) {
    return false;
  }
  return true;
}
