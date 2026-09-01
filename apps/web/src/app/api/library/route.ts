import { NextResponse, type NextRequest } from "next/server";
import { fetchLibrary, RuntimeApiError } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";

/** The browsable goof library — `visibility: "library"` definitions, latest version each. */
export async function GET(req: NextRequest) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, goofs: await fetchLibrary(session.streamerId) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}
