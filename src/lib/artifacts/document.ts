import { runtimeScriptTag } from "@/lib/acceptance/runtime";
import type { AppSource } from "@/lib/types";
import { assembleDocument } from "./html";

/**
 * 平台拼装的文档：预览和验收都用这一个函数，保证两边看到的是同一份东西。
 */

/** 沙箱里应用的基础样式 */
export const BASE_CSS =
  "*,*::before,*::after{box-sizing:border-box}html,body{margin:0;min-height:100%}" +
  "body{font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.5}";

export function buildPreviewDocument(app: AppSource, seed: Record<string, string>): string {
  return assembleDocument(app, { runtimeHtml: runtimeScriptTag(seed), baseCss: BASE_CSS });
}
