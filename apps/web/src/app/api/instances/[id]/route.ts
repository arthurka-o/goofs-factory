import { NextResponse, type NextRequest } from "next/server";
import { deleteInstance } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/**
 * Callers must confirm impact via `GET .../delete-impact` before calling DELETE.
 * A private definition and its versions are deleted once no instance remains; library definitions persist.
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
