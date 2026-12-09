/** Drawing a goof's mark, and the pass that fills in the definitions that predate the icon column. */
import { and, eq, isNull } from "drizzle-orm";
import { goofDefinitions, type Db } from "@goofs/db";
import type { Emit, Harness, IconPalette, IconStock } from "@goofs/harness";
import type { Scenario } from "@goofs/types";

export interface IconDeps {
  db: Db;
  harness: Harness;
  stock: IconStock;
  palette: IconPalette;
}

export interface IconDraw {
  definitionId: string;
  name: string;
  description: string;
  scenarios: Scenario[];
  signal: AbortSignal;
  /** Where the icon stage's retries and usage go: the run log for a build or a chat turn. */
  emit: Emit;
}

/** False when the call failed: a missing mark falls back to the name, and never fails the goof. */
export async function drawGoofIcon(
  deps: IconDeps,
  draw: IconDraw,
  options: { onlyIfUnset?: boolean } = {}
): Promise<boolean> {
  try {
    const result = await deps.harness.icon({
      name: draw.name,
      description: draw.description,
      scenarios: draw.scenarios,
      palette: deps.palette,
      stock: deps.stock,
      signal: draw.signal,
      emit: draw.emit,
    });
    const where =
      options.onlyIfUnset === true
        ? and(eq(goofDefinitions.id, draw.definitionId), isNull(goofDefinitions.iconSvg))
        : eq(goofDefinitions.id, draw.definitionId);
    const stored = deps.db
      .update(goofDefinitions)
      .set({ iconSvg: result.svg, iconAlt: result.alt })
      .where(where)
      .run();
    return stored.changes > 0;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.warn(`[icon] ${draw.definitionId}: ${why}`);
    return false;
  }
}

export interface BackfillResult {
  drawn: number;
  failed: number;
}

/**
 * Seeded, library and forked definitions have no build run to hang an icon on; one boot pass draws
 * them. `all` redraws what exists too, which is how a change to the icon stage reaches old goofs.
 */
export async function backfillIcons(
  deps: IconDeps,
  options: { all?: boolean } = {}
): Promise<BackfillResult> {
  const rows = deps.db
    .select({
      definitionId: goofDefinitions.id,
      name: goofDefinitions.name,
      description: goofDefinitions.description,
      scenarios: goofDefinitions.scenarios,
    })
    .from(goofDefinitions)
    .where(options.all === true ? undefined : isNull(goofDefinitions.iconSvg))
    .all();

  let drawn = 0;
  let failed = 0;
  for (const row of rows) {
    const stored = await drawGoofIcon(
      deps,
      {
        ...row,
        scenarios: row.scenarios ?? [],
        signal: new AbortController().signal,
        emit: () => {},
      },
      // The null pass yields to a build or chat that drew a fresher mark while it was running.
      { onlyIfUnset: options.all !== true }
    );
    if (stored) drawn += 1;
    else failed += 1;
  }
  return { drawn, failed };
}
