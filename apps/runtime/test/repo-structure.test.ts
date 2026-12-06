import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { REPO_ROOT } from "./contract-harness";

/**
 * The shape of the repository, checked rather than described.
 *
 * The README states the rule in one line — if it deploys it is under `apps/`, if it is imported
 * it is under `packages/`, if it is a goof it is under `goofs/`, if it is prose it is under
 * `docs/` — and nothing checked it. A directory can drift into the wrong place, or a package can
 * start depending on an app, and the only sign is a human noticing months later. Each rule below
 * is the one from the README, made into something that fails.
 */

interface PackageJson {
  name: string;
  private?: boolean;
  main?: string;
  types?: string;
  exports?: unknown;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

async function readPackage(dir: string): Promise<PackageJson> {
  return JSON.parse(await readFile(join(REPO_ROOT, dir, "package.json"), "utf8")) as PackageJson;
}

async function directoriesIn(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(REPO_ROOT, dir), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    out.push(entry.name);
  }
  return out.sort();
}

async function filesIn(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (path: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      // Build output, caches and scratch are not part of the shape.
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const next = join(path, entry.name);
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(next, `${rel}/`);
      else out.push(rel);
    }
  };
  await walk(join(REPO_ROOT, dir), "");
  return out.sort();
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("the repository keeps the shape the README says it has", () => {
  test("every app is a deployable process, and every package is an imported library", async () => {
    const offences: string[] = [];

    for (const app of await directoriesIn("apps")) {
      const pkg = await readPackage(`apps/${app}`);
      // Deployable means it has something to run.
      if (!pkg.scripts?.start && !pkg.scripts?.dev) {
        offences.push(`apps/${app} (${pkg.name}) has neither a start nor a dev script`);
      }
    }

    for (const lib of await directoriesIn("packages")) {
      const pkg = await readPackage(`packages/${lib}`);
      // Imported means there is a module entry point to import.
      if (!pkg.main && !pkg.exports) {
        offences.push(`packages/${lib} (${pkg.name}) has no main and no exports`);
      }
    }

    assert.deepEqual(offences, [], offences.join("\n"));
  });

  test("docs/ holds prose and nothing else", async () => {
    const offenders = (await filesIn("docs")).filter((file) => !file.endsWith(".md"));
    assert.deepEqual(offenders, [], `docs/ is prose: ${offenders.join(", ")}`);
  });

  test("goofs/ holds goofs and nothing else", async () => {
    const offenders = (await filesIn("goofs")).filter(
      (file) =>
        !file.startsWith("bingo/") &&
        !file.startsWith("curtain/") &&
        !file.startsWith("soundboard/") &&
        !file.startsWith("spotlight/") &&
        // The four goofs are one workspace package, so the directory carries its own manifest.
        !["package.json", "tsconfig.json"].includes(file)
    );
    assert.deepEqual(offenders, [], `goofs/ holds the four shipped goofs: ${offenders.join(", ")}`);
  });

  test("e2e/ holds the browser suite and nothing else", async () => {
    const offenders = (await filesIn("e2e")).filter(
      (file) =>
        !file.startsWith("test/") &&
        !file.startsWith("fixtures/") &&
        !file.startsWith("src/") &&
        !["package.json", "tsconfig.json"].includes(file)
    );
    assert.deepEqual(offenders, [], `e2e/ drives: ${offenders.join(", ")}`);
  });

  test("no package.json hides outside the four places one belongs", async () => {
    const offenders: string[] = [];
    // The root itself is a workspace root; the four directories are the only other places a
    // package may live.
    for (const dir of await directoriesIn(".")) {
      if (["apps", "packages", "goofs", "e2e", "docs", "node_modules", "data"].includes(dir)) continue;
      if (dir.startsWith(".")) continue;
      if (await exists(join(REPO_ROOT, dir, "package.json"))) {
        offenders.push(`${dir}/package.json`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join("\n"));
    assert.equal(await exists(join(REPO_ROOT, "AGENTS.md")), true, "the root keeps its agent instructions");
  });
});

describe("the dependency graph points one way", () => {
  test("a package never depends on an app", async () => {
    const offences: string[] = [];

    for (const lib of await directoriesIn("packages")) {
      const pkg = await readPackage(`packages/${lib}`);
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const dep of Object.keys(deps)) {
        if (dep.startsWith("@goofs/")) continue;
        const app = await directoriesIn("apps");
        const owners = [];
        for (const name of app) {
          const candidate = await readPackage(`apps/${name}`);
          if (candidate.name === dep) owners.push(`apps/${name}`);
        }
        if (owners.length > 0) offences.push(`packages/${lib} depends on ${dep} (${owners.join(", ")})`);
      }
    }

    assert.deepEqual(offences, [], offences.join("\n"));
  });

  test("a vendor's SDK is declared by one shared package, not two", async () => {
    // A vendor's vocabulary belongs to the package that owns it. Two shared packages declaring
    // the same vendor SDK is how that vocabulary starts leaking: one of them reaches past the
    // package that was supposed to hold it.
    //
    // An app is exempt: it configures and runs the thing, so it may name a vendor directly.
    // What may not happen is two *packages* doing it.
    const VENDOR_SDKS = ["@ai-sdk/anthropic", "@ai-sdk/openai", "@ai-sdk/deepseek", "@twurple/api", "@twurple/auth", "@twurple/eventsub-ws"];

    const owners = new Map<string, string[]>();
    for (const lib of await directoriesIn("packages")) {
      const pkg = await readPackage(`packages/${lib}`);
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const sdk of VENDOR_SDKS) {
        if (!(sdk in deps)) continue;
        owners.set(sdk, [...(owners.get(sdk) ?? []), `packages/${lib}`]);
      }
    }

    const offences = [...owners.entries()]
      .filter(([, dirs]) => dirs.length > 1)
      .map(([sdk, dirs]) => `${sdk} is declared by ${dirs.join(", ")}`);

    assert.deepEqual(offences, [], offences.join("\n"));
  });

  test("only the web app builds; every other package ships TypeScript source", async () => {
    const offenders: string[] = [];
    const all = [
      "apps/runtime",
      "apps/web",
      "e2e",
      "goofs",
      ...(await directoriesIn("packages")).map((p) => `packages/${p}`),
    ];

    for (const dir of all) {
      const pkg = await readPackage(dir);
      if (pkg.scripts?.build && pkg.name !== "@goofs/web") {
        offenders.push(`${dir} (${pkg.name}) has a build script: ${pkg.scripts.build}`);
      }
    }

    assert.deepEqual(offenders, [], offenders.join("\n"));
  });
});

describe("nothing is declared that is not used", () => {
  test("no declared dependency is unused", async () => {
    // Rule 1 says dead weight goes. A dependency nothing imports is the smallest possible piece
    // of it, and it is invisible in a diff until someone goes looking.
    const offences: string[] = [];

    /**
     * Dependencies that are legitimately never imported by name.
     *
     * A tool is run rather than imported, a type package exists only for the compiler, and the
     * JSX runtime needs react in scope whether or not a file names it.
     */
    const NEVER_IMPORTED = [
      /^@types\//,
      /^@typescript-eslint\//,
      /^typescript$/,
      /^tsx$/,
      /^eslint$/,
      /^react(-dom)?$/,
    ];

    const libDirs = await directoriesIn("packages");
    const all = [
      "apps/runtime",
      "apps/web",
      "e2e",
      "goofs",
      ...libDirs.map((p) => `packages/${p}`),
    ];

    // A workspace package's directory, so a package consumed as a directory rather than as a
    // module is recognised as used.
    const workspaceDir = new Map<string, string>();
    for (const dir of all) {
      workspaceDir.set((await readPackage(dir)).name, dir);
    }

    for (const dir of all) {
      const pkg = await readPackage(dir);
      const sources = (await filesIn(dir)).filter(
        (file) =>
          /\.(ts|tsx|mts|cts|mjs|js)$/.test(file) &&
          // A dependency only a test uses is a devDependency, and this test would otherwise
          // find itself: it names the packages it is looking for.
          !file.startsWith("test/") &&
          !/\.test\.[tj]sx?$/.test(file)
      );
      const text = (
        await Promise.all(sources.map((file) => readFile(join(REPO_ROOT, dir, file), "utf8")))
      ).join("\n");
      const scripts = Object.values(pkg.scripts ?? {}).join("\n");

      const declared = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const dep of Object.keys(declared)) {
        if (NEVER_IMPORTED.some((pattern) => pattern.test(dep))) continue;
        // A binary the package runs is used without being imported.
        if (new RegExp(`(^|[\\s/])${dep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([\\s]|$)`).test(scripts)) continue;
        // A workspace package consumed as a directory rather than as a module.
        const asPath = workspaceDir.get(dep);
        if (asPath && text.includes(asPath)) continue;
        if (text.includes(`"${dep}"`) || text.includes(`'${dep}'`) || text.includes(`"${dep}/`) || text.includes(`'${dep}/`)) continue;

        offences.push(`${dir} (${pkg.name}) declares ${dep} and never imports it`);
      }
    }

    assert.deepEqual(offences, [], offences.join("\n"));
  });
});
