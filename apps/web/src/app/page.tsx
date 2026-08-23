import Link from "next/link";
import { eq } from "drizzle-orm";
import { goofDefinitions, goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { devPagesEnabled } from "@/lib/dev";

/**
 * Every goof instance on this box, each linking to its own panel. A streamer has many goof
 * instances and each one is its own unit — its own state, its own overlay URL, its own
 * panel route.
 */
/** Reads live instance rows, so it must not be prerendered at build time. */
export const dynamic = "force-dynamic";

export default async function Home() {
  const rows = db
    .select({
      id: goofInstances.id,
      running: goofInstances.running,
      version: goofInstances.pinnedVersion,
      name: goofDefinitions.name,
      description: goofDefinitions.description,
    })
    .from(goofInstances)
    .innerJoin(goofDefinitions, eq(goofInstances.goofDefinitionId, goofDefinitions.id))
    .all();

  return (
    <main className="panel">
      <header>
        <h1>Goofs Factory</h1>
        <span className="row">
          {/* Dev-only, and gated at the route as well — this link is convenience, not the gate. */}
          {devPagesEnabled ? (
            <Link href="/dev" className="badge">
              Plumbing
            </Link>
          ) : null}
          <Link href="/api/twitch/connect" className="badge">
            Connect Twitch
          </Link>
          <Link href="/create" className="badge">
            New goof
          </Link>
        </span>
      </header>

      <p className="muted">
        Dry-mode needs no credentials — connect Twitch only to run a goof against real chat.
      </p>

      <section>
        <h2>Goof instances</h2>
        {rows.length === 0 ? (
          <p className="muted">
            None yet. <Link href="/create">Describe one</Link> and it gets built, or start the
            runtime with <code>pnpm dev</code> — it seeds the contract goofs on boot.
          </p>
        ) : (
          <ul className="instances">
            {rows.map((row) => (
              <li key={row.id}>
                <Link href={`/control/${row.id}`}>
                  <strong>{row.name}</strong>
                  <span className={row.running ? "badge running" : "badge"}>
                    {row.running ? "running" : "stopped"}
                  </span>
                </Link>
                <p className="muted">{row.description}</p>
                <code>
                  {row.id} · v{row.version}
                </code>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
