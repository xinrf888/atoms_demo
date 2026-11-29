"use client";

import type { ReactNode, RefObject } from "react";
import AppSandbox from "@/components/sandbox/AppSandbox";
import type { SandboxController } from "@/lib/acceptance/controller";
import type { StorageOp } from "@/lib/types";

/** 应用预览：沙箱里的生成应用。验收也在这里跑，所以它始终挂着，切到别的页签时只是藏起来。 */
export function PreviewPane({
  document,
  seed,
  onStorageOp,
  onError,
  controllerRef,
  mobile,
  overlay,
  stale,
  hidden,
}: {
  document: string | null;
  seed: Record<string, string>;
  onStorageOp: (op: StorageOp) => void;
  onError: (message: string) => void;
  controllerRef: RefObject<SandboxController | null>;
  mobile: boolean;
  overlay?: ReactNode;
  stale: boolean;
  hidden: boolean;
}) {
  if (!document) {
    return (
      <div className="flex h-full items-center justify-center px-8 text-center text-sm text-muted">
        应用做出来之后会显示在这里。团队每完成一步，这里都会更新。
      </div>
    );
  }
  return (
    <div className={`relative h-full ${hidden ? "absolute h-0 w-0 overflow-hidden opacity-0" : ""}`}>
      {stale && <div className="absolute right-3 top-3 z-10 rounded-full bg-warn-soft px-2.5 py-1 text-xs text-warn">团队正在按新的要求重做，下面是上一版</div>}
      <div className={`mx-auto h-full ${mobile ? "max-w-[390px]" : ""}`}>
        <AppSandbox document={document} seed={seed} onStorageOp={onStorageOp} onError={onError} controllerRef={controllerRef} frameWidth={mobile ? "mobile" : "full"} />
      </div>
      {overlay && !hidden && (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex justify-end">
          <div className="pointer-events-auto">{overlay}</div>
        </div>
      )}
    </div>
  );
}
