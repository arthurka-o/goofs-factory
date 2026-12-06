import { NextResponse, type NextRequest } from "next/server";
import { installLibraryGoof } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";
import { runtimeFailure, unauthorized } from "@/lib/guards";

/** "Add to my goofs": a fresh instance of a library definition, pinned to its latest version. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ definitionId: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) return unauthorized();

  const { definitionId } = await params;
  try {
    const result = await installLibraryGoof(definitionId, session.streamerId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return runtimeFailure(err);
  }
}
