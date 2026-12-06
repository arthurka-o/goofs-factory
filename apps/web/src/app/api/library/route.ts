import { NextResponse, type NextRequest } from "next/server";
import { fetchLibrary } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";
import { runtimeFailure, unauthorized } from "@/lib/guards";

/** The browsable goof library — `visibility: "library"` definitions, latest version each. */
export async function GET(req: NextRequest) {
  const session = sessionFromRequest(req);
  if (!session) return unauthorized();

  try {
    return NextResponse.json({ ok: true, goofs: await fetchLibrary(session.streamerId) });
  } catch (err) {
    return runtimeFailure(err);
  }
}
