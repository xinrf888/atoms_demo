import { randomId } from "./present";

/** 浏览器端访问接口的统一入口：带上访客编号，把错误变成可以直接显示的一句话。 */

const CID_KEY = "openline.cid";

let cachedCid: string | null = null;

export function clientId(): string {
  if (cachedCid) return cachedCid;
  try {
    cachedCid = localStorage.getItem(CID_KEY) || randomId();
    localStorage.setItem(CID_KEY, cachedCid);
  } catch {
    cachedCid = randomId();
  }
  return cachedCid;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Options = Omit<RequestInit, "body"> & { json?: unknown; timeoutMs?: number };

export async function api<T>(path: string, init: Options = {}): Promise<T> {
  const { json, timeoutMs = 30_000, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: { "Content-Type": "application/json", "X-Client-Id": clientId(), ...headers },
      body: json === undefined ? undefined : JSON.stringify(json),
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new ApiError(0, "TIMEOUT", "网络有点慢，请再试一次。");
    throw new ApiError(0, "NETWORK", "连不上服务器，请检查网络后再试。");
  }
  if (res.ok) return (await res.json()) as T;
  const err = (await res.json().catch(() => null))?.error;
  throw new ApiError(res.status, err?.code ?? "HTTP_" + res.status, err?.message ?? "请求没有成功，请再试一次。", err);
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "出了点问题，请再试一次。");
