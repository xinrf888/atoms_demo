import { NextResponse } from "next/server";

/** 接口层共用的东西：统一错误、统一返回、访客标识。 */

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function fail(status: number, code: string, message: string, extra?: Record<string, unknown>): never {
  throw new HttpError(status, code, message, extra);
}

/** 把任何异常变成统一的错误响应。消息是给用户看的大白话。 */
export function toErrorResponse(e: unknown): NextResponse {
  if (e instanceof HttpError) {
    return NextResponse.json({ error: { code: e.code, message: e.message, ...e.extra } }, { status: e.status });
  }
  const name = e instanceof Error ? e.name : "";
  if (name === "SeededProjectError") {
    return NextResponse.json({ error: { code: "CONFLICT", message: "示例项目是只读的。想改的话，先点“复制一份”。" } }, { status: 409 });
  }
  if (name === "ZodError") {
    return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "提交的内容格式不对。" } }, { status: 400 });
  }
  console.error("[openline] 接口出错", e);
  return NextResponse.json({ error: { code: "INTERNAL", message: "服务器出了个意外错误，请稍后再试。" } }, { status: 500 });
}

/** 接口的统一外壳：正常就返回 JSON，出错就返回统一的错误格式。 */
export async function handle(fn: () => unknown | Promise<unknown>, init?: ResponseInit): Promise<NextResponse> {
  try {
    const data = await fn();
    return NextResponse.json(data ?? { ok: true }, init);
  } catch (e) {
    return toErrorResponse(e);
  }
}

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * 限流用的"来源标识"。应用直接暴露在公网、前面没有反向代理，接口里拿不到网络地址；
 * 所以用浏览器本地生成并保存在 localStorage 里的访客编号（请求头 x-client-id），没有就归到"匿名"。
 * 它挡得住正常的重复点击和意外的脚本，挡不住蓄意伪造——真正的成本上限是全站每日预算。
 */
export function visitorKey(req: Request): string {
  const id = req.headers.get("x-client-id")?.trim() ?? "";
  return CLIENT_ID.test(id) ? `c:${id}` : "anon";
}
