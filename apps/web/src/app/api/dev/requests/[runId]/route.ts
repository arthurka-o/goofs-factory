import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { generationRuns } from "@goofs/db";
import { db } from "@/lib/db";
import { devPagesEnabled } from "@/lib/dev";

/**
 * On-demand delete of one generation run — the explicit path beside the 90-day redaction the
 * runtime runs at boot. A full removal: `generation_events` cascade via the foreign key.
 *
 * Gated on `devPagesEnabled`, the same flag the `/dev` pages are behind. There is no admin
 * session concept yet (`src/lib/dev.ts` says so), and a run carries streamer text, so a
 * flag that fails closed is the honest interim gate — this is an operator action, not a
 * streamer one.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  if (!devPagesEnabled) {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }

  const { runId } = await params;
  const result = db.delete(generationRuns).where(eq(generationRuns.id, runId)).run();

  if (result.changes === 0) {
    return NextResponse.json({ ok: false, error: "No such run" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
