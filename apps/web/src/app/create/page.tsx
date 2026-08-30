import Link from "next/link";
import { fetchCreateContext } from "@/lib/runtime";
import { requireSession } from "@/lib/require-session";
import CreateForm from "./CreateForm";

/** Reads the configured vendor from the runtime, so it must not be prerendered at build time. */
export const dynamic = "force-dynamic";

/**
 * The describe screen — the entry point the platform did not have.
 *
 * Everything it needs comes from the runtime rather than from constants here: which vendor is
 * configured (because the confirmation has to name what it is about to spend money on) and the
 * description that produced the worked example (because a placeholder that has drifted from
 * what the model is actually taught teaches the streamer the wrong register).
 */
export default async function CreatePage({
  searchParams,
}: {
  searchParams: Promise<{ describe?: string | string[] }>;
}) {
  await requireSession();

  // Carried from the home page's describe box, so a sentence typed on the way in survives.
  const { describe } = await searchParams;
  const initialDescription = Array.isArray(describe) ? describe[0] : describe;

  let context;
  try {
    context = await fetchCreateContext();
  } catch (err) {
    // The runtime being down is the ordinary failure here and it has an ordinary fix, so it
    // reads as an instruction rather than as a stack trace.
    return (
      <main className="panel">
        <header>
          <h1>New goof</h1>
          <Link href="/" className="badge">
            All goofs
          </Link>
        </header>
        <p className="error">
          Cannot reach the runtime — start it with <code>pnpm dev</code>.
        </p>
        <p className="muted">{err instanceof Error ? err.message : String(err)}</p>
      </main>
    );
  }

  return (
    <main className="panel">
      <header>
        <h1>New goof</h1>
        <Link href="/" className="badge">
          All goofs
        </Link>
      </header>

      <p className="muted">
        Describe the bit you want, in your own words. A sentence or two is enough.
      </p>

      <CreateForm context={context} initialDescription={initialDescription} />
    </main>
  );
}
