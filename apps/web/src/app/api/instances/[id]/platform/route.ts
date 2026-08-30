import { NextResponse, type NextRequest } from "next/server";
import type { PlatformAction } from "@goofs/types";
import { dispatchPlatformAction, RuntimeApiError } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/** Platform controls — start/stop, reset, dry-live, injection. A separate channel from a goof's own. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }

  const action = (await req.json()) as PlatformAction;

  try {
    const result = await dispatchPlatformAction(id, action);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}
