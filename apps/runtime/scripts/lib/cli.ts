/**
 * Shared bits for the runtime's probe scripts.
 *
 * Each probe has its own file because each does something specific; the boilerplate around
 * them — the `pnpm --` separator and failure printing — does not, and is what this module
 * owns.
 */

/**
 * `pnpm run <script> -- 60` forwards the `--` separator itself into argv, and forwards every
 * flag. Drop both so positional args can be read by index. Used by the probes that take a bare
 * number of seconds (`twitch-probe 30`, `platform-probe 45`).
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
