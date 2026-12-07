import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { Problem } from "@goofs/types";
import type { TestWorkerMessage, TestWorkerRequest } from "./test-worker";

const RUNTIME_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKER_PATH = join(dirname(fileURLToPath(import.meta.url)), "test-worker.ts");

/** Timeout covers the whole run, including the child's startup and esbuild. */
export const DEFAULT_TEST_TIMEOUT_MS = 15_000;

/**
 * Heap ceiling for generated code, in MB. A goof that allocates without bound dies as a failed
 * round rather than by pushing the runtime out of memory alongside it.
 */
const WORKER_HEAP_MB = 512;

/**
 * `.env` holds live vendor credentials, and generated code can read `process.env` and publish it into rendered state.
 * Only allowlisted variables are passed to the child.
 */
const ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "ESBUILD_BINARY_PATH"];

export interface RunBundleTestsOptions {
  timeoutMs?: number;
  /** The streamer pressed Stop: kill the child and answer with the one problem that says so. */
  signal?: AbortSignal;
}

function problem(message: string): Problem[] {
  return [{ file: BUNDLE_TEST, line: 0, message }];
}

/**
 * A hang is a failed round, not a stuck runtime: SIGKILL after the timeout.
 * Generated code runs as this user on this filesystem; lint bans are static, so sandbox it if exposed.
 */
export async function runBundleTests(
  files: GoofBundleFiles,
  options: RunBundleTestsOptions = {}
): Promise<Problem[]> {
  // Checked here rather than in the child so that a bundle without tests — which is not a
  // failing bundle — does not pay for a process to tell us so.
  if (typeof files[BUNDLE_TEST] !== "string") return [];
  if (options.signal?.aborted === true) return problem("The run was stopped before the tests started.");

  const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;

  /**
   * This process owns cleanup of the scratch dir because a killed child cannot clean up after itself.
   * The `goofs-test-` prefix must stay paired with `--ignore` in the `dev` script.
   */
  const cacheRoot = await mkdtemp(join(tmpdir(), "goofs-test-"));

  try {
    return await runInChild(files, cacheRoot, timeoutMs, options.signal);
  } finally {
    await rm(cacheRoot, { recursive: true, force: true });
  }
}

function runInChild(
  files: GoofBundleFiles,
  cacheRoot: string,
  timeoutMs: number,
  signal: AbortSignal | undefined
): Promise<Problem[]> {
  return new Promise((settle) => {
    /** Invoke as `node --import tsx` with cwd at the runtime package: pnpm does not hoist `tsx`, so the bare specifier must resolve there. */
    const child = spawn(
      process.execPath,
      ["--import", "tsx", `--max-old-space-size=${WORKER_HEAP_MB}`, WORKER_PATH],
      {
        cwd: RUNTIME_PKG_DIR,
        env: Object.fromEntries(
          ENV_ALLOWLIST.flatMap((key) =>
            process.env[key] === undefined ? [] : [[key, process.env[key]]]
          )
        ),
        // Generated code can write to stdout, and the runtime's log is not the place for it.
        // stderr is kept because it is the only account of a child that dies without a word.
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      }
    );

    let stage = "starting up";
    let stderr = "";
    let done = false;

    const finish = (problems: Problem[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      settle(problems);
    };

    const timer = setTimeout(() => {
      // SIGKILL, not SIGTERM: the process being killed is one that has stopped returning to
      // its event loop, so it will never run a signal handler.
      finish(
        problem(
          `The bundle's tests did not finish within ${Math.round(timeoutMs / 1000)}s while ${stage}.` +
            " A goof must return control to the platform — no unbounded loop, and no waiting on" +
            " anything that only a real stream would provide."
        )
      );
    }, timeoutMs);

    // The streamer pressed Stop. The caller throws this result away — it knows the run was
    // cancelled — so what matters here is that the child dies now rather than at the timeout.
    signal?.addEventListener("abort", () => finish(problem(`The run was stopped while ${stage}.`)), {
      once: true,
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      // Bounded: a chatty crash must not be able to grow this without limit.
      if (stderr.length < 4000) stderr += chunk.toString();
    });

    child.on("message", (message: TestWorkerMessage) => {
      if (message.type === "done") finish(message.problems);
      else if (message.stage === "compiling") stage = "compiling the bundle";
      else stage = `running ${JSON.stringify(message.name)}`;
    });

    child.on("error", (err) => {
      finish(problem(`Could not start the test runner: ${err.message}`));
    });

    // Only reached when the child died without reporting — a segfault, an OOM kill, or a
    // `process.exit` from somewhere inside generated code.
    child.on("exit", (code, signal) => {
      finish(
        problem(
          `The bundle's tests stopped without a result while ${stage}` +
            ` (${signal ? `killed by ${signal}` : `exit code ${code}`}).` +
            (stderr.trim() ? ` Output: ${stderr.trim().slice(0, 500)}` : "")
        )
      );
    });

    // Guarded: a child that failed to spawn has no channel, and `send` throwing here would
    // reject out of the pipeline as an exception rather than arriving as a failed round.
    try {
      child.send({ files, cacheRoot } satisfies TestWorkerRequest);
    } catch (err) {
      finish(problem(`Could not hand the bundle to the test runner: ${String(err)}`));
    }
  });
}
