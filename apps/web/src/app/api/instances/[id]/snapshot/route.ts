import { NextResponse } from "next/server";
import { fetchSnapshot } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/** The server component's snapshot can be stale before the WebSocket opens; this route re-fetches to cover that gap. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    return NextResponse.json({ ok: true, snapshot: await fetchSnapshot(id) });
  } catch (err) {
    return runtimeFailure(err);
  }
}
