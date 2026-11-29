"use client";

import { useCallback, useEffect, useState } from "react";

/** 档位（简洁 / 专业）是浏览器本地的偏好，服务端不关心（ADR-0003）。 */

export type DetailLevel = "simple" | "pro";

const KEY = "openline.detailLevel";
const EVENT = "openline:detail-level";

export function getDetailLevel(): DetailLevel {
  try {
    return localStorage.getItem(KEY) === "pro" ? "pro" : "simple";
  } catch {
    return "simple";
  }
}

export function useDetailLevel(): [DetailLevel, (v: DetailLevel) => void] {
  const [level, setLevel] = useState<DetailLevel>(getDetailLevel);
  useEffect(() => {
    const on = () => setLevel(getDetailLevel());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);
  const set = useCallback((v: DetailLevel) => {
    try {
      localStorage.setItem(KEY, v);
    } catch {
      // 隐私模式下可能存不了，本次仍然生效
    }
    setLevel(v);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [level, set];
}

const HINT_KEY = "openline.seenProHint";

/** 第一次来的人看一次提示：可以切到专业视图。返回 true 的那次就是"第一次"。 */
export function useProHint(): [boolean, () => void] {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let seen = false;
    try {
      seen = localStorage.getItem(HINT_KEY) === "1";
    } catch {
      seen = true;
    }
    const t = setTimeout(() => {
      if (!seen && getDetailLevel() === "simple") setShow(true);
    }, 300);
    return () => clearTimeout(t);
  }, []);
  const dismiss = useCallback(() => {
    setShow(false);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      // 忽略
    }
  }, []);
  return [show, dismiss];
}
