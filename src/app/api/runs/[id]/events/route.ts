import { ctx } from "@/lib/server/context";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** 实时事件流。只推订阅之后发生的事；之前发生的靠快照（GET /api/runs/:id）。 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { manager, repo } = ctx(req);
  const id = (await params).id;
  const run = repo.getRun(id);
  if (!run) return Response.json({ error: { code: "NOT_FOUND", message: "这次运行不存在。" } }, { status: 404 });

  const sub = manager.subscribe(id);
  const encoder = new TextEncoder();
  let ping: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      ping = setInterval(() => controller.enqueue(encoder.encode(`: ping\n\n`)), 15_000);
      req.signal.addEventListener("abort", () => sub.close());
      send({ type: "hello", status: run.status });
      try {
        for await (const event of sub.events) send(event);
        controller.close();
      } catch {
        // 对方断开了连接
      } finally {
        if (ping) clearInterval(ping);
        sub.close();
      }
    },
    cancel() {
      sub.close();
    },
  });
  return new Response(stream, { headers: HEADERS });
}
