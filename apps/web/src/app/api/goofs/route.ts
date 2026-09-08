import { NextResponse, type NextRequest } from "next/server";
import type { PlatformId, SubmittedScenario } from "@goofs/types";
import { RuntimeApiError, startGeneration } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";

/**
 * Starts a generation. The browser never reaches the runtime directly, so this is where the
 * internal token gets attached — same shape as every other privileged route here.
 *
 * It answers as soon as the job exists rather than when the goof does. The runtime's 409s
 * come through unchanged and both mean "not now" rather than "broken": no vendor is
 * configured, or this streamer already has a generation running.
 */
export async function POST(req: NextRequest) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }

  const body = (await req.json()) as {
    description?: unknown;
    override?: unknown;
    scenarios?: unknown;
    platforms?: unknown;
  };
  const description = typeof body.description === "string" ? body.description.trim() : "";

  if (!description) {
    return NextResponse.json(
      { ok: false, error: "Describe the goof you want." },
      { status: 400 }
    );
  }

  try {
    // The scenarios go through as they arrived: the runtime is the one that has to decide
    // what a sentence is, since it is the one handing them to a model. Two coercions would be
    // two answers to that question, and the one here would be the one nobody tested.
    const job = await startGeneration(
      session.streamerId,
      description,
      body.override === true,
      Array.isArray(body.scenarios) ? (body.scenarios as SubmittedScenario[]) : [],
      Array.isArray(body.platforms) ? (body.platforms as PlatformId[]) : undefined
    );
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}
