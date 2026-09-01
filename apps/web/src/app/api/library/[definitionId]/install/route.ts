import { NextResponse, type NextRequest } from "next/server";
import { installLibraryGoof, RuntimeApiError } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";

/** "Add to my goofs": a fresh instance of a library definition, pinned to its latest version. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ definitionId: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }
  const { definitionId } = await params;
  try {
    const result = await installLibraryGoof(definitionId, session.streamerId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}
