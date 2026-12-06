import { NextResponse, type NextRequest } from "next/server";
import { deleteInstance } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/**
 * Delete a streamer's installed goof. The runtime stops it, drops the instance and its live
 * state, and — for a private definition with no instance left — the definition and every
 * version too. A library definition is shared and stays; the same goof re-installs from the
 * library. The client is expected to have confirmed against `GET .../delete-impact` first.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    const result = await deleteInstance(id);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
