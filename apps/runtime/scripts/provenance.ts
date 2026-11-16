/**
 * `pnpm provenance` — the review queue.
 *
 * The repo carries thousands of comment lines, nearly all written by an agent Arthur does not
 * read, all in the voice of settled fact. He cannot tell which are worth his attention. This
 * prints the ones that are: every `inferred:` claim, grouped by file, so the review surface is
 * ~40 lines instead of 8,700.
 *
 * `decided:` and `observed:` are printed too, collapsed to one line each, because "Arthur said
 * this" appearing in a diff is itself worth a glance. `measured:` is printed only when its
 * evidence pointer does not resolve — a measurement that was never kept is an inference in
 * costume, and that is the failure worth catching mechanically.
 *
 * Markers are stripped from the generation prompt by `surface.ts`, so the vocabulary is free to
 * live in `@goofs/goof-sdk`'s doc comments.
 *
 * No network, no credentials, no metered spend. `pnpm test` holds the assertions.
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { PROVENANCE_MARKERS } from "@goofs/codegen";
import { REPO_ROOT } from "../test/harness";

/** Marker → the class, for display. Order is the review order: cheapest trust first. */
const CLASSES = ["decided:", "observed:", "measured:", "inferred:"] as const;
type Class = (typeof CLASSES)[number];

/**
 * Source-bearing trees. `goofs/` is included — contract goofs are read by the harness.
 *
 * `quarantine/` is deliberately absent. It holds documents that were never checked against the
 * code, and a claim in one of them is not a claim about this tree.
 */
const ROOTS = ["packages", "apps", "goofs", "docs", "test"];

const FILES = /\.(ts|tsx|md)$/;
const SKIP_DIR = new Set(["node_modules", ".next", ".turbo", "dist", ".git"]);

/**
 * A marker must lead its own line, in the same shape `stripMarkers` accepts. If these two ever
 * drift the script silently under-reports, so the test asserts they agree.
 */
const MARKER_LINE = new RegExp(
  `^[ \\t]*(?:\\*+|//)?[ \\t]*(${PROVENANCE_MARKERS.join("|")})`,
  "gm"
);

/**
 * The evidence pointer a `measured:` claim must cite: a repo-relative path, optionally
 * backticked and with `:line` or trailing punctuation. Deliberately loose about shape and
 * strict about existence — the check that matters is that the file is there, not that the
 * citation is pretty.
 */
const EVIDENCE = /`?([\w./-]+(?:\/[\w.-]+)*)`?/g;

interface Claim {
  file: string;
  line: number;
  klass: Class;
  text: string;
  evidence?: string[];
  unresolved?: string[];
}

async function sourceFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // A root that does not exist is not an error; the list is a convenience.
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIR.has(entry.name)) continue;
        await walk(join(dir, entry.name));
      } else if (FILES.test(entry.name)) {
        out.push(join(dir, entry.name));
      }
    }
  };
  await walk(root);
  return out.sort();
}

/**
 * The claim as one readable line: the marked sentence, trimmed to something that fits a
 * terminal. Multi-sentence rationale after the marker is dropped — the queue points at the
 * file, it does not replace reading it.
 */
function firstLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 140 ? flat : `${flat.slice(0, 137)}...`;
}

async function exists(relPath: string): Promise<boolean> {
  try {
    await stat(join(REPO_ROOT, relPath));
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const claims: Claim[] = [];

  for (const root of ROOTS) {
    for (const file of await sourceFiles(join(REPO_ROOT, root))) {
      const rel = relative(REPO_ROOT, file);
      const lines = (await readFile(file, "utf8")).split("\n");

      for (const [i, raw] of lines.entries()) {
        MARKER_LINE.lastIndex = 0;
        const match = MARKER_LINE.exec(raw);
        if (!match) continue;

        const claim: Claim = {
          file: rel,
          line: i + 1,
          klass: match[1] as Class,
          text: firstLine(raw.slice(match.index + match[0].length)),
        };

        if (claim.klass === "measured:") {
          const cited = [...claim.text.matchAll(EVIDENCE)]
            .map((m) => m[1])
            .filter((p) => !/^\.+$/.test(p));
          claim.evidence = cited;
          const checks = await Promise.all(
            cited.map(async (p) => ((await exists(p)) ? null : p))
          );
          claim.unresolved = checks.filter((p): p is string => p !== null);
        }

        claims.push(claim);
      }
    }
  }

  claims.sort(
    (a, b) =>
      CLASSES.indexOf(a.klass) - CLASSES.indexOf(b.klass) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line
  );

  const byClass = (k: Class) => claims.filter((c) => c.klass === k);
  const unresolved = claims.filter((c) => c.klass === "measured:" && c.unresolved!.length > 0);

  for (const klass of CLASSES) {
    const found = byClass(klass);
    if (found.length === 0) continue;

    const heading =
      klass === "inferred:"
        ? "INFERRED — my reasoning, not approved. This is the list."
        : klass === "measured:"
          ? "MEASURED — evidence pointer does not resolve, so it is an inference in costume"
          : klass === "observed:"
            ? "OBSERVED — first-hand"
            : "DECIDED — Arthur asked for this or signed it off";
    console.log(`\n${heading}  (${found.length})\n`);

    let lastFile = "";
    for (const c of found) {
      if (c.file !== lastFile) {
        console.log(`  ${c.file}`);
        lastFile = c.file;
      }
      const suffix =
        c.klass === "measured:" && c.unresolved!.length
          ? `   <- no such path: ${c.unresolved!.join(", ")}`
          : "";
      console.log(`    ${String(c.line).padStart(5)}  ${c.text}${suffix}`);
    }
  }

  console.log(
    `\n${claims.length} marked claims. ` +
      `${byClass("inferred:").length} are inferences waiting on a decision; ` +
      `${byClass("decided:").length} are yours; ` +
      `${unresolved.length} cite evidence that is not there.\n`
  );

  if (unresolved.length > 0) {
    console.log("A `measured:` claim whose path does not exist is the one failure worth");
    console.log("fixing before you read anything else: it is the claim most likely to");
    console.log("be believed because it carries a citation.\n");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});