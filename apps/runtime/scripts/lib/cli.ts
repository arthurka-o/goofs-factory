/**
 * `pnpm run <script> -- 60` passes the `--` separator and every flag into argv.
 * Probes accept a bare positional number of seconds; flags are dropped.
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
