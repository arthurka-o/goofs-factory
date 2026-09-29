import ts from "typescript";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
} from "@goofs/goof-sdk";

/**
 * Targeted edits to a bundle file, in place, with a match that has to be *uniquely* located.
 *
 * Adapted from opencode's `edit` tool (`packages/opencode/src/tool/edit.ts`, MIT) — the idea,
 * not the code. Three things differ and are worth saying why:
 *
 * - **Three tiers, not nine.** opencode's cascade runs all the way to a Levenshtein-scored
 *   block matcher, because its `oldString` comes from a *read* tool whose output is truncated
 *   at 2,000 lines and can be mis-transcribed from what was actually on disk. Ours comes from
 *   the model that just wrote the file, verbatim, in its own context. A wrong fuzzy match is
 *   also worse here than there: a silently mangled bundle still typechecks, and the repair
 *   loop's next round has to work out why the behaviour changed.
 * - **No filesystem.** Our "files" are strings in a record, so there is no path, no encoding,
 *   no BOM, no line-ending detection and no per-file lock. All of opencode's file plumbing is
 *   absent because all of the problem is absent.
 * - **A parse check instead of LSP diagnostics.** Same idea — tell the caller whether their
 *   edit is valid — at 0.22 ms instead of a full typecheck's 277 ms.
 *
 * The `isDisproportionateMatch` guard is ported near-verbatim. It is the single thing that
 * makes the fuzzy tiers safe to ship: it refuses to let a one-line `oldString` be "helpfully"
 * expanded into a forty-line deletion.
 */

/** The five files a round may edit. `logic.test.ts` is deliberately absent — see below. */
export const EDITABLE_BUNDLE_FILES = [
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_CONTROLS,
  BUNDLE_CAPABILITIES,
  BUNDLE_VIEW,
] as const;

export type EditableBundleFile = (typeof EDITABLE_BUNDLE_FILES)[number];

/**
 * The test file is not in that list, and that absence is the mechanism.
 *
 * A repair round is told its test is failing. If it could rewrite the test, the cheapest fix
 * for any failing round would be to weaken the assertion, and the whole gate would measure
 * nothing. The bundle schema already prevents this — `logic.test.ts` is not one of its fields,
 * so there is nowhere to *return* a different test through. The edit tool has to hold the
 * same line, from the other direction: no way to change it in place either.
 */
export function isEditableBundleFile(name: string): name is EditableBundleFile {
  return name !== BUNDLE_TEST && (EDITABLE_BUNDLE_FILES as readonly string[]).includes(name);
}

/** Thrown when a replacement cannot be applied. Every message names the remedy. */
export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditError";
  }
}

export interface ReplaceOptions {
  replaceAll?: boolean;
}

/**
 * Apply `oldString` → `newString` to `content`, and return the new content.
 *
 * **Fails rather than guessing.** A model that gets a "provide more context" has one action
 * available to it and takes it; a model handed a silently-wrong edit spends the rest of the
 * round working out why the goof stopped behaving.
 */
export function replaceInFile(
  content: string,
  oldString: string,
  newString: string,
  options: ReplaceOptions = {}
): string {
  if (oldString === newString) {
    throw noChangeError(content, oldString);
  }
  if (oldString.trim().length === 0) {
    throw new EditError(
      "oldString is empty. Give the exact text in the file to replace — a few lines of " +
        "surrounding context is what makes the match unique."
    );
  }

  // Whether a candidate was ever *found* but matched more than once. Kept because the two
  // failures need different remedies and the model only has the message to go on: "not found"
  // sends it back to re-read a file it already has, "not unique" sends it to widen the text,
  // and telling it the first when the truth is the second costs a round on a loop that was
  // never going to resolve.
  let sawAmbiguous = false;

  for (const find of [exact, trimmedBoundary, lineTrimmed, whitespaceCollapsed]) {
    for (const search of find(content, oldString)) {
      const index = content.indexOf(search);
      if (index === -1) continue;

      // Only checked on the fuzzy tiers. An exact match is by definition the right span, and
      // a guard that fired on it would refuse edits the model got exactly right.
      if (search !== oldString && isDisproportionateMatch(search, oldString)) {
        throw new EditError(
          `Refusing to replace ${countLines(search)} lines with a ${countLines(oldString)}-line ` +
            "oldString — the match found is much larger than what you asked to change. Re-read " +
            "the file and give the exact text of just the part you mean to replace."
        );
      }

      if (options.replaceAll) {
        return content.split(search).join(newString);
      }
      const lastIndex = content.lastIndexOf(search);
      if (index !== lastIndex) {
        sawAmbiguous = true;
        continue;
      }
      return content.slice(0, index) + newString + content.slice(index + search.length);
    }
  }

  throw sawAmbiguous ? ambiguous(oldString) : notFound(oldString);
}

function notFound(oldString: string): EditError {
  return new EditError(
    "Could not find that text in the file. It has to match what is there now, including " +
      "indentation. You asked to replace:\n" +
      preview(oldString)
  );
}

/**
 * The `oldString === newString` case, told apart from the case it is usually mistaken for.
 *
 * "No change to apply, do not call this tool" is the right answer to a model that has just
 * thought of a no-op. It is the **wrong** answer to a model whose copy of the file is one edit
 * old — it already made this replacement, so from where it stands the two strings match, and
 * telling it to do nothing sends it back to a file it has no way to re-read. Measured on a
 * failed revision (2026-09-29): a revise round sent exactly that call twice, each time
 * immediately after making the change, and spent the rest of its budget re-guessing.
 *
 * So the question is not "are the strings equal" — it is "is that text in the file *now*".
 * Present means the model really did ask for nothing; absent means its copy is stale, and
 * that is a different failure with a different move.
 */
function noChangeError(content: string, oldString: string): EditError {
  if (content.includes(oldString)) {
    return new EditError(
      "No change to apply: oldString and newString are identical, and that text is in the " +
        "file. To keep the text as it is, do not call this tool at all."
    );
  }
  return new EditError(
    "oldString and newString are identical, and that text is **not** in the file — so this is " +
      "not a no-op, it is an edit you already made. The text you sent was:\n" +
      preview(oldString) +
      "\nEither that change is already in place and you are done, or your copy of the file is " +
      "out of date. The text above has to be what is in the file right now; if you have made " +
      "several edits, re-read the file before editing it again."
  );
}

function ambiguous(oldString: string): EditError {
  return new EditError(
    "That text appears more than once in the file, so there is no way to know which one you " +
      "meant. Include a couple more lines around it to make it unique, or pass replaceAll to " +
      "change every occurrence. You asked to replace:\n" +
      preview(oldString)
  );
}

/* ------------------------------------------------------------------ *
 * Match tiers. Each yields candidate substrings *of `content`*, so the *
 * caller can splice without knowing how the match was found.         *
 * ------------------------------------------------------------------ */

/** 1. Literal. The common case, and the only one that cannot be wrong. */
function* exact(content: string, oldString: string): Generator<string> {
  if (content.includes(oldString)) yield oldString;
}

/**
 * 2. Literal, ignoring the old string's own leading and trailing whitespace.
 *
 * A model reproducing a block that starts a line very often carries the newline before it
 * with them. That is a difference in the *request*, not in the file, and refusing it sends
 * the model off to re-read something it already has.
 */
function* trimmedBoundary(content: string, oldString: string): Generator<string> {
  const trimmed = oldString.trim();
  if (trimmed !== oldString && content.includes(trimmed)) yield trimmed;
}

/**
 * 3. Line-for-line, ignoring each line's own indentation. The last line may be a *prefix* of
 *    the line it matches, because a model quoting a region from its context routinely stops
 *    mid-line.
 *
 * Indentation is the one difference that a round hits constantly: the model indents a
 * continuation line by four spaces where the file has two, and every tier after this one
 * would be guessing about content when the answer was two spaces of indent.
 *
 * The prefix allowance is the part that needs care. Taking "N lines from the anchor" as the
 * candidate would be simpler and wrong: the candidate would run to the end of the content
 * line, and replacing it would **delete the tail the model never mentioned** — in the test
 * fixture, `.publish({ imageUrl: null })` would vanish. So the candidate stops exactly where
 * the needle stops and the tail is left alone.
 */
function* lineTrimmed(content: string, oldString: string): Generator<string> {
  const haystack = content.split("\n");
  const needle = oldString.split("\n");
  if (needle.length < 2) return;

  for (let i = 0; i + needle.length <= haystack.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      const target = haystack[i + j].trim();
      const wanted = needle[j].trim();
      if (j === needle.length - 1) {
        if (!target.startsWith(wanted)) {
          ok = false;
          break;
        }
      } else if (target !== wanted) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    // The span, line by line, with the last one cut at the needle's length rather than at
    // the end of the content line.
    let start = 0;
    for (let k = 0; k < i; k++) start += haystack[k].length + 1;
    let end = start;
    for (let k = i; k < i + needle.length - 1; k++) end += haystack[k].length + 1;
    const lastLine = haystack[i + needle.length - 1];
    const lead = lastLine.length - lastLine.trimStart().length;
    end += lead + needle[needle.length - 1].trim().length;
    yield content.slice(start, end);
  }
}

/**
 * 4. Runs of whitespace match runs of whitespace, within a line.
 *
 * Last because it is the loosest: a blank line in the modeler's mental model is one space
 * here, and two in the file.
 *
 * `[^\S\n]+` rather than `\s+` is load-bearing. `\s` includes newlines, so a *single-line*
 * oldString could match a span running across three of them — a model asking to change one
 * line and the edit landing on three. That is precisely the failure
 * `isDisproportionateMatch` exists to prevent, and the cheap fix is not to let this tier
 * produce such a span in the first place.
 */
function* whitespaceCollapsed(content: string, oldString: string): Generator<string> {
  if (oldString.includes("\n")) return;
  const pattern = oldString
    .trim()
    .split(/\s+/)
    .map(escapeRegExp)
    .join("[^\\S\\n]+");
  const re = new RegExp(pattern, "g");
  for (const match of content.matchAll(re)) {
    if (match[0] !== undefined) yield match[0];
  }
}

/**
 * Whether a fuzzy match found a span much larger than what was asked to change.
 *
 * Ported in spirit from opencode's `isDisproportionateMatch`, where it is the guard that makes
 * the looser tiers safe: a one-line `oldString` that "matches" forty lines is a model that
 * meant something else entirely.
 *
 * **Honest note on how much it does here.** In opencode that is most of the point, because
 * their `BlockAnchorReplacer` matches a *variable-sized* block by Levenshtein score and is
 * the one tier that can over-match by an order of magnitude. Our cascade has no such tier —
 * `lineTrimmed` matches a window of exactly the needle's length, and `whitespaceCollapsed` is
 * confined to one line. So this is defence-in-depth against a tier being added later, not a
 * load-bearing guard today. It is 10 lines and it stays.
 */
export function isDisproportionateMatch(search: string, oldString: string): boolean {
  const oldLines = countLines(oldString);
  const searchLines = countLines(search);
  if (searchLines >= Math.max(oldLines + 3, oldLines * 2)) return true;
  if (oldLines === 1) return false;
  return (
    search.trim().length >
    Math.max(oldString.trim().length + 500, oldString.trim().length * 4)
  );
}

function countLines(text: string): number {
  return text.split("\n").length;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function preview(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}

/* ------------------------------------------------------------------ *
 * The check that runs after every edit.                                  *
 * ------------------------------------------------------------------ */

/**
 * Did that edit leave `file` as something the loader could still read?
 *
 * **A parse check, not a typecheck, and the difference is 0.22 ms against 277 ms.** The
 * damage a string replacement actually does is structural — a truncated match, a lost brace,
 * a file that no longer parses. A typecheck catches a subtler thing (a cross-file
 * inconsistency) that `validateBundle` already catches at the end of every round, so paying
 * for it per edit buys latency rather than coverage. On a 4 GB VPS that arithmetic is not
 * close.
 *
 * Returns the messages to hand the model, or an empty array when the file still parses.
 */
export function parseCheck(file: EditableBundleFile, contents: string): string[] {
  const source = ts.createSourceFile(
    file,
    contents,
    ts.ScriptTarget.ES2022,
    /* setParentNodes */ false,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] })
    .parseDiagnostics;
  if (!diagnostics || diagnostics.length === 0) return [];

  return diagnostics.slice(0, 5).map((d) => {
    const where =
      d.start !== undefined
        ? `${file}:${source.getLineAndCharacterOfPosition(d.start).line + 1}`
        : file;
    return `${where}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  });
}

/**
 * The working copy a round mutates.
 *
 * Seeded from the last good bundle, edited in place, and handed to validation at the end of
 * the round. The copy is what makes a failed round cheap: on the next round the harness
 * re-seeds from `latest`, so a round's bad edits are discarded with the round rather than
 * compounding into the next one.
 */
export interface EditSession {
  files: GoofBundleFiles;
  /** How many edits landed. A round that edits forty times is not converging. */
  edits: number;
}

export function startEditSession(seed: GoofBundleFiles): EditSession {
  return { files: { ...seed }, edits: 0 };
}
