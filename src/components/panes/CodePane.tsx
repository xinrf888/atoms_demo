"use client";

import { useEffect, useRef, useState } from "react";

/** 代码页签（专业档）：生成时实时出现，生成完可以直接改，改完重新验收。 */
export function CodePane({
  html,
  draft,
  streaming,
  pending,
  readOnly,
  onSave,
}: {
  html: string | null;
  draft: string | null;
  streaming: boolean;
  pending: boolean;
  readOnly: boolean;
  onSave: (html: string) => Promise<void>;
}) {
  const [text, setText] = useState(html ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const live = useRef<HTMLPreElement>(null);

  // 代码更新了（重新生成或恢复版本），而用户没有未保存的改动时，跟着更新
  const [seenHtml, setSeenHtml] = useState(html);
  if (seenHtml !== html) {
    setSeenHtml(html);
    if (!dirty) setText(html ?? "");
  }

  useEffect(() => {
    if (live.current) live.current.scrollTop = live.current.scrollHeight;
  }, [draft]);

  if (streaming && draft) {
    return (
      <div className="flex h-full flex-col">
        <div className="mb-2 text-xs text-muted">工程师正在写代码，下面是实时输出…</div>
        <pre ref={live} className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-5 text-muted">{draft}</pre>
      </div>
    );
  }

  if (!html) return <div className="text-sm text-muted">代码生成后会显示在这里。</div>;

  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-center gap-3 text-xs text-muted">
        {readOnly ? (
          <span>示例项目是只读的。想改代码，先到“概览”里复制一份。</span>
        ) : (
          <>
            <button
              type="button"
              disabled={pending || !dirty}
              onClick={async () => {
                setErr(null);
                try {
                  await onSave(text);
                  setDirty(false);
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "没有保存成功。");
                }
              }}
              className="h-8 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-40"
            >
              保存并重新验收
            </button>
            <span>{dirty ? "有改动还没保存。" : "改完之后会先做静态检查，再在预览里重新验收。"}</span>
          </>
        )}
        {err && <span className="text-bad">{err}</span>}
      </div>
      <textarea
        value={text}
        readOnly={readOnly}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
        className="min-h-0 flex-1 resize-none rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-5 outline-none focus:border-accent"
      />
    </div>
  );
}
