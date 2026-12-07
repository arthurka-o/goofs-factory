import { NextResponse, type NextRequest } from "next/server";
import { forkInstance } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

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
