/** Unit D. The unique-match edit engine behind `edit_file`. */
export type EditResult =
  | { ok: true; text: string; linesChanged: number }
  | { ok: false; reason: string };

/**
 * Replaces `oldText` with `newText` in `source`, and refuses rather than guessing when the
 * match is not unique. `reason` is read by the model, so it says what to do next.
 *
 * Three tiers of exact match, adapted from opencode's edit tool (the idea, not the code), and
 * no fuzzy tier beyond indentation: our `oldText` comes from the model that just read or wrote
 * the file, and a silently mangled bundle still typechecks, so the next round has to work out
 * why the behaviour changed. Fails rather than guessing for the same reason — a model handed a
 * wrong edit spends the round debugging; a model told to widen its text widens it.
 */
export function replaceUnique(source: string, oldText: string, newText: string): EditResult {
  if (oldText === newText) {
    return {
      ok: false,
      reason: "No change to apply: oldText and newText are identical. To keep the text as it is, do not call this tool.",
    };
  }
  if (oldText.trim().length === 0) {
    return {
      ok: false,
      reason: "oldText is empty. Give the exact text in the file to replace, with a line or two either side of it.",
    };
  }

  // Whether a candidate was ever found but matched more than once. The two failures need
  // different remedies and the model only has the message to go on: "not found" sends it back
  // to read_file, "not unique" sends it to widen the text, and reporting the first when the
  // truth is the second costs a round on a loop that was never going to resolve.
  let sawAmbiguous = false;

  for (const find of [exact, trimmedBoundary, lineTrimmed]) {
    for (const search of find(source, oldText)) {
      const index = source.indexOf(search);
      if (index === -1) continue;
      if (source.lastIndexOf(search) !== index) {
        sawAmbiguous = true;
        continue;
      }
      const text = source.slice(0, index) + newText + source.slice(index + search.length);
      return { ok: true, text, linesChanged: linesChanged(source, text) };
    }
  }

  const lead = sawAmbiguous
    ? "That text appears more than once in the file, so there is no way to know which one you meant. Include a couple more lines around it to make it unique."
    : "Could not find that text in the file. It has to match what is there now, including indentation — read_file gives you the exact text.";
  return { ok: false, reason: `${lead} You asked to replace:\n${preview(oldText)}` };
}

/* ------------------------------------------------------------------ *
 * Match tiers. Each yields candidate substrings *of `source`*, so the *
 * caller can splice without knowing how the match was found.          *
 * ------------------------------------------------------------------ */

/** 1. Literal. The common case, and the only one that cannot be wrong. */
function* exact(source: string, oldText: string): Generator<string> {
  if (source.includes(oldText)) yield oldText;
}

/**
 * 2. Literal, ignoring the old text's own leading and trailing whitespace. A model
 * reproducing a block that starts a line often carries the newline before it with it, and that
 * is a difference in the request, not in the file.
 */
function* trimmedBoundary(source: string, oldText: string): Generator<string> {
  const trimmed = oldText.trim();
  if (trimmed !== oldText && source.includes(trimmed)) yield trimmed;
}

/**
 * 3. Line for line, ignoring each line's own indentation — the one difference a round hits
 * constantly. The last line may be a *prefix* of the line it matches, because a model quoting
 * a region routinely stops mid-line; the candidate stops where the needle stops, so replacing
 * it leaves the tail of that line alone rather than deleting what the model never mentioned.
 */
function* lineTrimmed(source: string, oldText: string): Generator<string> {
  const haystack = source.split("\n");
  const needle = oldText.split("\n").map((line) => line.trim());
  if (needle.length < 2) return;

  // Where each line starts in `source`, so a matched window can be spliced by offset.
  const starts: number[] = [];
  let at = 0;
  for (const line of haystack) {
    starts.push(at);
    at += line.length + 1;
  }

  const last = needle.length - 1;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    const fits = needle.every((wanted, j) => {
      const target = haystack[i + j].trim();
      return j === last ? target.startsWith(wanted) : target === wanted;
    });
    if (!fits) continue;
    const line = haystack[i + last];
    const end = starts[i + last] + (line.length - line.trimStart().length) + needle[last].length;
    yield source.slice(starts[i], end);
  }
}

/**
 * How far the edit moved, in lines — the larger of the two sides, not their sum, so a one-line
 * replacement reads as one line and a rewrite does not read as a keystroke.
 */
function linesChanged(before: string, after: string): number {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
    tail++;
  }
  return Math.max(a.length - head - tail, b.length - head - tail);
}

function preview(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}
