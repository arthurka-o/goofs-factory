/** The palette's data model and ranking, kept free of React so it can be tested on its own. */

/** One thing the palette can do. `confirm` keeps a second question inside the palette instead of stacking dialogs. */
export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  /** Right-aligned detail: the current value, the version, the shortcut. */
  hint?: string;
  /** Extra words search should match, beyond the label and group. */
  keywords?: string;
  disabled?: boolean;
  disabledReason?: string;
  confirm?: { title: string; body?: string; label: string; tone?: "primary" | "danger" };
  run: () => void;
}

export interface PaletteGroup {
  name: string;
  items: PaletteCommand[];
}

/** Subsequence match with a bonus for adjacency: "stg" finds "Start the goof", "goof" finds it faster. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (q === "") return 0;
  const t = text.toLowerCase();

  const direct = t.indexOf(q);
  if (direct !== -1) return 1000 - direct;

  // Loose subsequences match almost anything ("voice" inside a sentence), so a scattered
  // match only counts when its first letter starts a word.
  const boundary = (index: number) =>
    index === 0 || /[\s·:—–\-/(]/.test(t[index - 1] ?? "");

  let best: number | null = null;
  for (let start = t.indexOf(q[0]); start !== -1; start = t.indexOf(q[0], start + 1)) {
    if (!boundary(start)) continue;
    let score = 0;
    let previous = start - 1;
    let matched = true;
    for (const char of q) {
      const next = t.indexOf(char, previous + 1);
      if (next === -1) {
        matched = false;
        break;
      }
      score += next === previous + 1 ? 14 : 4;
      previous = next;
    }
    if (matched && (best === null || score > best)) best = score;
  }
  return best;
}

export function scoreCommand(query: string, command: PaletteCommand): number | null {
  const label = fuzzyScore(query, command.label);
  const meta = fuzzyScore(query, `${command.group} ${command.keywords ?? ""}`);
  if (label === null && meta === null) return null;
  return (label ?? 0) * 2 + (meta ?? 0);
}

/** Recents lead only while the search is empty; a query ranks every command by match. */
export function groupCommands(
  commands: PaletteCommand[],
  recentIds: string[],
  query: string
): PaletteGroup[] {
  const push = (groups: PaletteGroup[], command: PaletteCommand) => {
    const found = groups.find((g) => g.name === command.group);
    if (found) found.items.push(command);
    else groups.push({ name: command.group, items: [command] });
  };

  const groups: PaletteGroup[] = [];

  if (query.trim() === "") {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const recent = recentIds.map((id) => byId.get(id)).filter((c): c is PaletteCommand => !!c);
    const recentSet = new Set(recent.map((c) => c.id));
    if (recent.length > 0) groups.push({ name: "Recent", items: recent });
    for (const command of commands) if (!recentSet.has(command.id)) push(groups, command);
    return groups;
  }

  const ranked = commands
    .map((command) => ({ command, score: scoreCommand(query, command) }))
    .filter((row): row is { command: PaletteCommand; score: number } => row.score !== null)
    .sort((a, b) => b.score - a.score);

  // A weak scattered match is noise next to a strong one: keep what is close to the best hit.
  const cutoff = (ranked[0]?.score ?? 0) * 0.3;
  for (const { command, score } of ranked) if (score >= cutoff) push(groups, command);
  return groups;
}
