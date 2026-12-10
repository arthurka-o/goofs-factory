import { NextResponse, type NextRequest } from "next/server";
import { routeControl } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/** controlId is never validated against a list of known controls; any string such as `board:7` is accepted. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const gate = instanceGate(req, id);
  if (gate) return gate;

  const body = (await req.json()) as { controlId?: string; value?: unknown };

  if (typeof body.controlId !== "string") {
    return NextResponse.json({ ok: false, error: "controlId is required" }, { status: 400 });
  }

  try {
    const result = await routeControl(
      id,
      body.controlId,
      (body.value ?? null) as never
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
