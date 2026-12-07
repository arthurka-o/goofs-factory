import { NextResponse, type NextRequest } from "next/server";
import { fetchChat, sendChat } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/**
 * Chat returns a job id; poll /api/goofs/[jobId] for the result, as with builds.
 * Chat never repins the instance; changed files become a version promoted from the Versions panel.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  const body = (await req.json()) as { text?: unknown; override?: unknown };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ ok: false, error: "Say what you want changed." }, { status: 400 });
  }

  try {
    return NextResponse.json({ ok: true, job: await sendChat(id, text, body.override === true) });
  } catch (err) {
    return runtimeFailure(err);
  }
}

/** The visible chat so far, for the streamer to read back. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    return NextResponse.json({ ok: true, messages: await fetchChat(id) });
  } catch (err) {
    return runtimeFailure(err);
  }
}
