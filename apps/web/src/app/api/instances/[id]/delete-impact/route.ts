import { NextResponse, type NextRequest } from "next/server";
import { fetchDeleteImpact } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/** What deleting this installed goof would destroy — the confirm dialog reads its wording from here. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    return NextResponse.json({ ok: true, impact: await fetchDeleteImpact(id) });
  } catch (err) {
    return runtimeFailure(err);
  }
}
