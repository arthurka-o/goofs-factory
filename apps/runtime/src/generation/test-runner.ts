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

/**
 * How long a bundle's whole test run gets, including the child's startup and esbuild.
 *
 * Both hand-written goofs finish in milliseconds once running, and the fixed costs — Node
 * boot, tsx, a cold esbuild — are under a second. Fifteen is not a budget anything legitimate
 * approaches; it is the point past which "still working" and "never returning" stop being
 * worth telling apart.
 */
export const DEFAULT_TEST_TIMEOUT_MS = 15_000;

/**
 * Heap ceiling for generated code, in MB. A goof that allocates without bound dies as a failed
 * round rather than by pushing the runtime out of memory alongside it.
 */
const WORKER_HEAP_MB = 512;

/**
 * Environment handed to generated code.
 *
 * `.env` is loaded into the runtime's own environment and holds real vendor credentials. The
 * lint bans stop a bundle opening a socket, but nothing stops it *reading* `process.env` and
 * publishing what it finds into state, which the overlay and the panel both render. An
 * allowlist is the cheapest possible fix and it costs nothing here: compilation needs a PATH
 * and somewhere to write, and generated code needs neither.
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
 * Compiles a bundle and runs its own `logic.test.ts` against it, reporting failures in the
 * shape the repair loop already speaks.
 *
 * This is the platform executing generated code in order to *decide whether to keep it*, and
 * it happens in a child process that exists for the length of one run — see `test-worker.ts`.
 * The isolation is what the timeout is built on: killing a thread that is spinning inside
 * generated code is not something a single process can do to itself, so for as long as this
 * ran in-process a generated `while (true)` hung the runtime. That was tolerable while
 * generation was a CLI someone was watching, and stopped being tolerable when `/create` put
 * the trigger behind a browser button.
 *
 * Three things the child boundary buys, in the order they matter:
 *
 * - **A hang is a failed round.** SIGKILL after {@link DEFAULT_TEST_TIMEOUT_MS}, reported as a
 *   problem naming whichever case was in flight, so the repair round can act on it.
 * - **Credentials are not in the room.** See {@link ENV_ALLOWLIST}.
 * - **A crash or an OOM costs one round**, not the process holding every live instance.
 *
 * What it is still not: generated code runs as this user, with this filesystem. The lint bans
 * are what keep it away from both, and they are static. A real sandbox is still the answer if
 * anything here is ever exposed to someone who is not the streamer who typed the description.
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
   * The scratch dir is owned by *this* process because a killed child cannot clean up after
   * itself, and the timeout path is the one that matters most here.
   *
   * The `goofs-test-` prefix is paired with `--ignore` in this package's `dev` script. It used
   * to be load-bearing: compiling here wrote a module, importing it put that module into `tsx
   * watch`'s watched set — it watches the graph it actually loads, wherever that is — and the
   * `rm` below then deleted a watched file, which tsx read as a change and restarted on. The
   * restart landed just as a goof was stored and the streamer was redirected to its panel,
   * which then could not reach the runtime; it cost an afternoon, because every visible symptom
   * pointed at the store path.
   *
   * Moving the import into the child ends that by construction — this process no longer loads
   * anything from here. The ignore stays as insurance for the next thing that compiles into a
   * temp dir in-process, and because it is free.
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
    /**
     * `node --import tsx` rather than the `tsx` binary, and with the runtime package as cwd.
     *
     * This is what the package's own `test` script already does, so it is the invocation
     * proven to work here; the cwd is what makes the bare `tsx` specifier resolve, since it is
     * a devDependency of this package and pnpm does not hoist it to the root.
     */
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
