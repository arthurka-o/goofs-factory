import { NextResponse, type NextRequest } from "next/server";
import type { PlatformAction } from "@goofs/types";
import { dispatchPlatformAction } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/** Platform controls — start/stop, reset, dry-live, injection. A separate channel from a goof's own. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const gate = instanceGate(req, id);
  if (gate) return gate;

  const action = (await req.json()) as PlatformAction;

  try {
    const result = await dispatchPlatformAction(id, action);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
