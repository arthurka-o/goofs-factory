import { NextResponse, type NextRequest } from "next/server";
import { repinInstance } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/**
 * Promote or roll back: repin this instance to another version. `resetState` is passed through
 * when the client is explicit (the panel confirms an incompatible switch); otherwise the
 * runtime decides from whether `state.ts` changed.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  const body = (await req.json()) as {
    version?: unknown;
    definitionId?: unknown;
    resetState?: unknown;
  };
  const version = Number(body.version);
  if (!Number.isInteger(version) || version < 1) {
    return NextResponse.json({ ok: false, error: "A version number is required" }, { status: 400 });
  }

  try {
    const result = await repinInstance(id, version, {
      ...(typeof body.definitionId === "string" ? { definitionId: body.definitionId } : {}),
      ...(typeof body.resetState === "boolean" ? { resetState: body.resetState } : {}),
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
