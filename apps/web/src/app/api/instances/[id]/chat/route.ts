import { NextResponse, type NextRequest } from "next/server";
import { fetchChat, RuntimeApiError, sendChat } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/**
 * The chat over one instance. A message is a job like a build is (the same `/api/goofs/[jobId]`
 * poll follows it), and a turn that changed files is a new version the streamer promotes from
 * the Versions panel — the instance is never repinned from here.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }

  const body = (await req.json()) as { text?: unknown; override?: unknown };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ ok: false, error: "Say what you want changed." }, { status: 400 });
  }

  try {
    const job = await sendChat(id, text, body.override === true);
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

/** The visible chat so far, for the streamer to read back. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }

  try {
    return NextResponse.json({ ok: true, messages: await fetchChat(id) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}
