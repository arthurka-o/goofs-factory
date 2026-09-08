/**
 * Runs the platform's own checks against a bundle on disk — and spends nothing.
 *
 * `validateBundle` (lint bans, the synthesized `__platform-contract.ts` typecheck, the
 * capability and scenario checks), then `compileBundle` through the real loader, then the
 * bundle's own `logic.test.ts` if it has one. No vendor, no keys, no DB — exactly the gate a
 * generation round is put through, pointed at a directory instead of a model's answer.
 *
 * The reason it exists: when a generation does not converge, the question is whether the
 * contract is rejecting a shape the model was told to produce (the platform's fault, and free
 * to fix) or the model wrote something wrong (its fault, and a repair round's job). Point this
 * at a `generate-web` round dir to find out, fix the platform side, re-run this until the same
 * bundle passes, and only then spend a real round to confirm end to end.
 *
 *   pnpm --filter @goofs/runtime validate-bundle apps/runtime/generated/web/<slug>/round-1
 *   pnpm --filter @goofs/runtime validate-bundle <dir> --platform twitch
 *   pnpm --filter @goofs/runtime validate-bundle <dir> --scenarios <run.json>
 */
import "../src/env";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  formatValidationProblems,
  validateBundle,
  type ValidateOptions,
} from "@goofs/codegen";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { env } from "../src/env";
import { BundleCompileError, compileBundle } from "../src/goof/loader";
import { runBundleTests } from "../src/goof/testRunner";

interface Args {
  dir: string;
  /** `undefined` = infer from the manifest; `[]` = an explicit `--platform none`. */
  platforms: PlatformId[] | undefined;
  scenariosPath: string | null;
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime validate-bundle <dir> [options]

  --platform <p>       twitch | none — the step-0 pick the bundle is held to. Default:
                       inferred from a twitch:* token in capabilities.ts.
  --scenarios <path>   a run.json (from generate-web) or a JSON array of scenarios, so
                       the sentence-level checks run too. Default: static checks only.

  Exits 0 only if validation, compilation and the bundle's own tests all pass.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { dir: "", platforms: undefined, scenariosPath: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--platform") {
      const raw = argv[++i];
      if (raw !== "twitch" && raw !== "none") usage("--platform needs: twitch | none");
      args.platforms = raw === "none" ? [] : ["twitch"];
    } else if (arg === "--scenarios") {
      args.scenariosPath = argv[++i] ?? usage("--scenarios needs a path");
    } else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
    else if (args.dir) usage("One directory, please.");
    else args.dir = arg;
  }
  if (!args.dir) usage("Which bundle directory?");
  return args;
}

async function readBundleDir(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files[entry.name] = await readFile(join(dir, entry.name), "utf8");
    }
  }
  return files;
}

/** The step-0 pick, when `--platform` did not say: a `twitch:*` token in the manifest. */
function inferPlatforms(files: GoofBundleFiles): PlatformId[] {
  return /["'`]twitch:/.test(files["capabilities.ts"] ?? "") ? ["twitch"] : [];
}

async function loadScenarios(path: string): Promise<Scenario[]> {
  const at = resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const parsed = JSON.parse(await readFile(at, "utf8")) as unknown;
  if (Array.isArray(parsed)) return parsed as Scenario[];
  const fromRun = (parsed as { approved?: unknown; drafted?: unknown }).approved
    ?? (parsed as { drafted?: unknown }).drafted;
  if (Array.isArray(fromRun)) return fromRun as Scenario[];
  usage(`${path} is not a scenario array or a run.json with an approved/drafted list`);
}

const args = parseArgs(process.argv.slice(2));
// `pnpm --filter` runs us with cwd at the package, not where the command was typed; INIT_CWD
// is where it was typed, so a relative path means what the caller expects.
const dir = resolve(process.env.INIT_CWD ?? process.cwd(), args.dir);
const files = await readBundleDir(dir);
if (Object.keys(files).length === 0) usage(`No .ts/.tsx files in ${dir}`);

const platforms = args.platforms ?? inferPlatforms(files);
const scenarios = args.scenariosPath ? await loadScenarios(args.scenariosPath) : [];

console.log(`bundle: ${dir}`);
console.log(`files:  ${Object.keys(files).sort().join(", ")}`);
console.log(
  `held to: platform ${platforms.join(", ") || "none"}` +
    `${scenarios.length ? `, ${scenarios.length} scenario(s)` : ", static checks only"}\n`
);

let failed = false;

// ---- 1. validateBundle -----------------------------------------------------
const options: ValidateOptions = { platforms, ...(scenarios.length ? { scenarios } : {}) };
const validation = validateBundle(files, options);
if (validation.ok) {
  console.log("validate: ok");
} else {
  failed = true;
  console.log(`validate: ${validation.problems.length} problem(s)`);
  for (const line of formatValidationProblems(validation.problems)) console.log(`  ${line}`);
}

// ---- 2. compileBundle (only meaningful once validation passes) ------------
if (validation.ok) {
  try {
    const compiled = await compileBundle(files, { cacheRoot: env.goofCacheDir });
    console.log(
      `compile:  ok — ${compiled.bundleHash.slice(0, 12)},` +
        ` [${compiled.capabilities.join(", ") || "no capabilities"}],` +
        ` ${compiled.controlsManifest.length} control(s),` +
        ` ${compiled.viewChunkPath ? "an overlay" : "no overlay"}`
    );
  } catch (err) {
    failed = true;
    console.log("compile:  FAILED (validation passed, so this is a hole in it)");
    const problems = err instanceof BundleCompileError ? err.problems : [String(err)];
    for (const p of problems) console.log(`  ${p}`);
  }
}

// ---- 3. the bundle's own logic.test.ts -----------------------------------
if (validation.ok && typeof files["logic.test.ts"] === "string") {
  const testProblems = await runBundleTests(files);
  if (testProblems.length === 0) {
    console.log("tests:    ok");
  } else {
    failed = true;
    console.log(`tests:    ${testProblems.length} failure(s)`);
    for (const line of formatValidationProblems(testProblems)) console.log(`  ${line}`);
  }
} else if (validation.ok) {
  console.log("tests:    none in the bundle");
}

process.exit(failed ? 1 : 0);
