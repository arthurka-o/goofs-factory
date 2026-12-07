import { NextResponse, type NextRequest } from "next/server";
import type { PlatformId, SubmittedScenario } from "@goofs/types";
import { startGeneration } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";
import { runtimeFailure, unauthorized } from "@/lib/guards";

/** A runtime 409 means not now, not broken: no vendor is configured, or this streamer already has a generation running. */
export async function POST(req: NextRequest) {
  const session = sessionFromRequest(req);
  if (!session) return unauthorized();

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
    // The runtime interprets each scenario sentence before it reaches the model, so this route must not coerce them.
    const job = await startGeneration(
      session.streamerId,
      description,
      body.override === true,
      Array.isArray(body.scenarios) ? (body.scenarios as SubmittedScenario[]) : [],
      Array.isArray(body.platforms) ? (body.platforms as PlatformId[]) : undefined
    );
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    return runtimeFailure(err);
  }
}
