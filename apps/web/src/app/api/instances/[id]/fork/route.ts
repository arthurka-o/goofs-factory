import { NextResponse, type NextRequest } from "next/server";
import { forkInstance } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/**
 * "Customize" a library goof: fork it into a private definition this streamer owns and repin
 * this instance to v1 (a byte copy — state and pool survive). A step-13 revision then works
 * on the private definition.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    const result = await forkInstance(id);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
