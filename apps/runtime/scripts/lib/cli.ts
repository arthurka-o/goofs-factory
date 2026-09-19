/**
 * Shared bits for the runtime's CLI scripts.
 *
 * Each probe and tool has its own file because each does something specific; the boilerplate
 * around them — argument parsing, the `pnpm --` separator, failure printing, the polling
 * helper the web-path drivers use to wait a job out — does not, and is what this module owns.
 */

/**
 * `pnpm run <script> -- 60` forwards the `--` separator itself into argv, and forwards every
 * flag. Drop both so positional args can be read by index. Used by the probes that take a bare
 * number of seconds (`twitch-probe 30`, `platform-probe 45`) or a free description
 * (`triage-probe -- "..."`); the tool scripts keep their own `parseArgs` because they have a
 * fixed set of named flags rather than one positional.
 */
export function dropSep(argv: string[]): string[] {
  return argv.filter((arg) => arg !== "--" && !arg.startsWith("--"));
}

/** Reason-style text and a usage hint, then exit non-zero. The `hint` is shown on its own line. */
export function fail(message: string, hint?: string): never {
  console.error(`FAILED: ${message}`);
  if (hint) console.error(`  ${hint}`);
  process.exit(1);
}

/** Generic `usage()` for scripts that have one canonical form — the probe scripts. */
export function usage(prog: string, summary: string, details: string): never {
  console.error(`${summary}

  pnpm --filter @goofs/runtime ${prog} [options]
${details}`);
  process.exit(2);
}

/**
 * Validates `--reasoning` / `--tests-reasoning` style values against the enum the rest of the
 * system uses. `arg` is the flag name (`"--reasoning"`), reported on a mismatch.
 */
export function effort(arg: string, raw: string | undefined): "none" | "low" | "high" {
  if (raw !== "none" && raw !== "low" && raw !== "high") {
    fail(`${arg} needs one of: none, low, high`);
  }
  return raw;
}

/** Read stdin until EOF. Used by the tool scripts that accept a description on stdin (`-`). */
export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

/** `result.name` → filesystem slug. Same rules across the tool scripts. */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "goof"
  );
}

/**
 * Polls a job every 500ms until it reaches a terminal state for the current phase, logging the
 * status/phase transitions. Used by the web-path drivers (`generate-web`, `revise-web`) to turn
 * the in-memory job model into a synchronous wait.
 *
 * The terminal state depends on which phase the script is driving — `generate-web` polls twice,
 * once after the draft phase and once after the build phase, and accepts `scenarios` or `done`
 * respectively as the end of the wait. `accept` is the set of statuses that mean "stop polling
 * and return"; any other status means keep waiting.
 */
export async function settle<T extends { status: string; phase?: string; round?: number }>(
  getJob: () => T | undefined,
  accept: ReadonlySet<string>,
  sleepMs = 500
): Promise<T> {
  let last = "";
  for (;;) {
    const job = getJob();
    if (!job) throw new Error("job vanished");
    const where = job.phase ? `${job.status}/${job.phase} (round ${job.round ?? 0})` : job.status;
    if (where !== last) {
      console.log(`  · ${where}`);
      last = where;
    }
    if (accept.has(job.status)) return job;
    await new Promise<void>((resolve) => setTimeout(resolve, sleepMs));
  }
}
