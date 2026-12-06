import { NextResponse, type NextRequest } from "next/server";
import { fetchVersions } from "@/lib/runtime";
import { instanceGate, runtimeFailure } from "@/lib/guards";

/** A goof's version history — rollback targets, changelogs, and state-compat with what runs now. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const gate = instanceGate(req, id);
  if (gate) return gate;

  try {
    return NextResponse.json({ ok: true, ...(await fetchVersions(id)) });
  } catch (err) {
    return runtimeFailure(err);
  }
}
