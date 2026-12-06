import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { REPO_ROOT } from "./contract-harness";

/**
 * The README's claims, checked.
 *
 * A README that names a command the repository does not have is worse than no README: it is
 * the first thing a newcomer runs. The version claims go the same way — a `.nvmrc` that the
 * `engines` field rejects is a contradiction the reader has to resolve themselves.
 */

interface RootPackageJson {
  scripts?: Record<string, string>;
  engines?: { node?: string };
  packageManager?: string;
}

async function readRootPackage(): Promise<RootPackageJson> {
  return JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8")) as RootPackageJson;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(join(REPO_ROOT, path));
    return true;
  } catch {
    return false;
  }
}

describe("the README is true", () => {
  test("every command it tells you to run exists", async () => {
    const readme = await readFile(join(REPO_ROOT, "README.md"), "utf8");
    const pkg = await readRootPackage();

    // pnpm's own commands, not scripts of this repository.
    const BUILT_IN = new Set([
      "install", "add", "remove", "exec", "dlx", "publish", "run", "why", "list", "outdated",
      "store", "prune", "update", "upgrade", "audit", "import", "fetch", "pack", "deploy",
      "env", "init", "licenses", "rebuild", "restart", "root", "recursive", "repo", "setup",
      "star", "view", "whoami", "config", "completion", "help",
    ]);

    const commands = new Set<string>();
    // `pnpm <script>` — a script of the root package. Filtered, `pnpm --filter x` and
    // `pnpm exec` are not root scripts.
    for (const match of readme.matchAll(/pnpm (?!--filter\b|--exec\b)([a-z][a-z:-]*)/g)) {
      if (!BUILT_IN.has(match[1])) commands.add(match[1]);
    }

    const missing = [...commands].filter((command) => !(command in (pkg.scripts ?? {})));
    assert.deepEqual(missing, [], `The README names scripts that do not exist: ${missing.join(", ")}`);
    assert.ok(commands.size > 0, "the README names at least one command");
  });

  test("every path in its layout table exists", async () => {
    const readme = await readFile(join(REPO_ROOT, "README.md"), "utf8");
    const paths = [...readme.matchAll(/^\| `([^`]+)` \|/gm)].map((match) => match[1]);

    assert.ok(paths.length >= 4, "the layout table lists the top-level directories");
    const missing: string[] = [];
    for (const path of paths) {
      if (!(await exists(path))) missing.push(path);
    }
    assert.deepEqual(missing, [], `The layout table names directories that do not exist: ${missing.join(", ")}`);
  });

  test("the Node version it names is one the repository accepts", async () => {
    const pkg = await readRootPackage();
    const nvmrc = (await readFile(join(REPO_ROOT, ".nvmrc"), "utf8")).trim();
    const range = pkg.engines?.node ?? "";

    // The range is a list of `>=A <B` pairs. The version has to fall inside one of them.
    const accepted = range
      .split("||")
      .map((part) => part.trim())
      .map((part) => {
        const match = part.match(/^>=\s*(\S+)\s*<\s*(\S+)$/);
        return match ? { from: match[1], to: match[2] } : null;
      })
      .filter((part): part is { from: string; to: string } => part !== null);

    assert.ok(accepted.length > 0, `the engines field has a range this test understands: ${range}`);

    const parts = nvmrc.split(".").map(Number);
    const compare = (a: string, b: string): number => {
      const left = a.split(".").map(Number);
      const right = b.split(".").map(Number);
      for (let i = 0; i < 3; i += 1) {
        if ((left[i] ?? 0) !== (right[i] ?? 0)) return (left[i] ?? 0) - (right[i] ?? 0);
      }
      return 0;
    };

    const inside = accepted.some((part) => compare(nvmrc, part.from) >= 0 && compare(nvmrc, part.to) < 0);
    assert.ok(inside, `.nvmrc says ${nvmrc}, which the engines field (${range}) does not accept`);
    assert.ok(parts.length === 3, `.nvmrc holds a full version: ${nvmrc}`);
  });

  test("the package manager it names is the one the repository pins", async () => {
    const readme = await readFile(join(REPO_ROOT, "README.md"), "utf8");
    const pkg = await readRootPackage();

    const claimed = readme.match(/pnpm (\d+)/)?.[1];
    assert.ok(claimed, "the README names a pnpm version");
    const pinned = pkg.packageManager?.replace(/^pnpm@/, "");
    assert.ok(pinned, "the repository pins a package manager");
    // The README names a major version; the repository pins an exact one inside it.
    assert.ok(
      pinned.startsWith(`${claimed}.`),
      `the README says pnpm ${claimed}, the repository pins ${pinned}`
    );
  });
});
