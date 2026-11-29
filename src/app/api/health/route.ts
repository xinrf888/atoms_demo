import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ok: true, model: Boolean(process.env.MODEL_API_KEY) });
}
