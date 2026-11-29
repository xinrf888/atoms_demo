"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { LOAD_ABORTED, SandboxController } from "@/lib/acceptance/controller";
import { runtimeScriptTag } from "@/lib/acceptance/runtime";
import type { StorageOp } from "@/lib/types";

export interface AppSandboxProps {
  /** 完整的 HTML 文档（还没带运行时；带了就原样使用） */
  document: string;
  /** 应用的初始数据（key → value），由运行时的存储垫片接管 */
  seed: Record<string, string>;
  onStorageOp: (op: StorageOp) => void;
  onError: (message: string) => void;
  /** 拿到控制器后可以直接 load 验收任务文档、runPlan */
  controllerRef?: RefObject<SandboxController | null>;
  /** mobile：iframe 限宽 390 像素并居中 */
  frameWidth?: "full" | "mobile";
}

const RUNTIME_MARKER = "__OPENLINE_RUNTIME__";

/** 文档里还没有运行时时，把初始数据和运行时插到 <head> 最前面；已有运行时的文档原样返回 */
export function embedRuntime(document: string, seed: Record<string, string>): string {
  if (document.includes(RUNTIME_MARKER)) return document;
  const tag = runtimeScriptTag(seed);
  const head = /<head[^>]*>/i.exec(document);
  if (!head) return tag + document;
  const at = head.index + head[0].length;
  return document.slice(0, at) + tag + document.slice(at);
}

export default function AppSandbox({
  document: doc,
  seed,
  onStorageOp,
  onError,
  controllerRef,
  frameWidth = "full",
}: AppSandboxProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // 回调走 ref：父组件每次渲染传新的函数也不会重建控制器
  const callbacks = useRef({ onStorageOp, onError });
  const [controller, setController] = useState<SandboxController | null>(null);

  useLayoutEffect(() => {
    callbacks.current = { onStorageOp, onError };
  });

  // 挂载时创建控制器；卸载时销毁
  useLayoutEffect(() => {
    const el = iframeRef.current;
    if (!el) return;
    const c = new SandboxController(el, {
      onStorage: (op) => callbacks.current.onStorageOp(op),
      onError: (message) => callbacks.current.onError(message),
    });
    setController(c);
    if (controllerRef) controllerRef.current = c;
    return () => {
      c.destroy();
      if (controllerRef) controllerRef.current = null;
      setController(null);
    };
  }, [controllerRef]);

  // 文档或初始数据变了就重新装入
  const seedJson = JSON.stringify(seed ?? {});
  useLayoutEffect(() => {
    if (!controller || !doc) return;
    controller.load(embedRuntime(doc, JSON.parse(seedJson))).catch((err: unknown) => {
      // 被新的加载取代、或卸载时中止，不算错误
      if (err instanceof Error && err.name === LOAD_ABORTED) return;
      callbacks.current.onError(err instanceof Error ? err.message : String(err));
    });
  }, [controller, doc, seedJson]);

  const mobile = frameWidth === "mobile";
  return (
    <div
      className={`h-full w-full min-h-[360px] overflow-hidden rounded-lg border border-border bg-surface ${
        mobile ? "flex justify-center" : ""
      }`}
    >
      <iframe
        ref={iframeRef}
        title="应用预览"
        sandbox="allow-scripts"
        className={`h-full border-0 bg-white ${mobile ? "w-[390px] max-w-full" : "w-full"}`}
      />
    </div>
  );
}
