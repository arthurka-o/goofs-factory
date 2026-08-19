import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@goofs/db";
import { seedGoofBundle } from "../../../apps/runtime/src/goof/seed";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "..", "..", "..");
const FIXTURES_DIR = resolve(HERE, "..", "fixtures");

/** Seeded only here. See `fixtures/duet/state.ts` for why it is not a third contract goof. */
export const DUET = {
  slug: "duet",
  definitionId: "def-duet",
  name: "Duet",
  description: "Two speakers voiced at once, so the overlay's per-speaker audio graph has a caller.",
  kind: "static" as const,
};

export interface Instance {
  id: string;
  overlayToken: string;
}

export interface Platform {
  runtimeUrl: string;
  webUrl: string;
  /** The URL OBS would load. */
  overlayUrl(instanceId: string): string;
  start(instanceId: string): Promise<void>;
  press(instanceId: string, controlId: string, value?: unknown): Promise<{ handled: boolean }>;
  /** A simulated chat message. Dry-mode is the same runtime with the chat source swapped. */
  inject(instanceId: string, userLogin: string, text: string): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Both real processes, against a scratch database, with the credential-free TTS fixture
 * provider bound.
 *
 * Deliberately the real `apps/runtime` and the real `apps/web` rather than anything
 * in-process: the failures this harness exists to catch — a media element that Chrome
 * collects mid-`play()`, an analyser reading a cross-origin stream as silence, a view chunk
 * 404ing on a dotted cache path — all live in the seams *between* the two servers and the
 * browser. An in-process harness would have reproduced none of them.
 */
export async function startPlatform(): Promise<Platform> {
  const dir = await mkdtemp(join(tmpdir(), "goofs-browser-"));
  const cacheRoot = join(dir, "goof-cache");
  const runtimePort = await freePort();
  const webPort = await freePort();
  // `localhost`, not `127.0.0.1`. Next's dev server treats any host it does not recognise as
  // a cross-origin request and 403s `/_next/*` — including the client runtime chunk, so the
  // page serves, renders its server HTML, and then never hydrates. The overlay host mounts
  // its view chunk from an effect, so the symptom is an empty overlay with a 403 on a file
  // nobody was looking at.
  const runtimeUrl = `http://localhost:${runtimePort}`;
  const webUrl = `http://localhost:${webPort}`;
  const internalToken = "browser-harness-token";

  /**
   * Every path here is absolute. The root `.env` states them relative to the repo root, and
   * each process runs from its own package directory — the bug that had the two apps quietly
   * opening two different databases. Set explicitly in the child environment, they also win
   * over whatever the developer's own `.env` says, which is what keeps a real TTS key from
   * turning a test run into metered spend.
   */
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PATH: join(dir, "goofs.db"),
    TTS_AUDIO_DIR: join(dir, "tts"),
    UPLOADS_DIR: join(dir, "uploads"),
    GOOF_CACHE_DIR: cacheRoot,
    GOOFS_DIR: join(REPO_ROOT, "goofs"),
    TTS_PROVIDER: "fixture",
    INTERNAL_API_TOKEN: internalToken,
    STREAMER_ID: "harness-streamer",
    TWITCH_LOGIN: "harness_streamer",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    RUNTIME_HTTP_PORT: String(runtimePort),
    RUNTIME_PUBLIC_URL: runtimeUrl,
    NEXT_PUBLIC_RUNTIME_URL: runtimeUrl,
    NEXT_PUBLIC_RUNTIME_WS_URL: `ws://localhost:${runtimePort}`,
    SITE_URL: webUrl,
    // Relative, and inside `apps/web` — Next resolves this against the app directory, not as
    // an absolute path. Its own directory rather than `.next` because Next keeps a dev-server
    // lock in there and refuses to start a second server against it, so without this the
    // harness cannot run at all while `pnpm dev` is up.
    NEXT_DIST_DIR: ".next-harness",
  };

  // Seeded before the runtime boots, through the same function that seeds the contract goofs
  // — a lookalike written here could drift from the real seeding path without failing.
  const db = createDb(env.DATABASE_PATH!);
  await seedGoofBundle(
    { db, goofsDir: FIXTURES_DIR, streamerId: env.STREAMER_ID!, cacheRoot },
    DUET
  );
  (db as unknown as { $client: { close(): void } }).$client.close();

  /**
   * `next-env.d.ts` is generated, tracked, and rewritten to name whichever `distDir` last ran
   * — so a harness run leaves a checked-in file pointing at `.next-harness` and the next
   * `pnpm typecheck` reads types out of a directory only the tests build. Captured here and
   * written back on the way out, which keeps the isolation from leaking into the working tree.
   */
  const nextEnvPath = join(REPO_ROOT, "apps", "web", "next-env.d.ts");
  const nextEnv = await readFile(nextEnvPath, "utf8").catch(() => null);

  const children: ChildProcess[] = [];
  const stop = async () => {
    for (const child of children) child.kill("SIGTERM");
    await Promise.all(children.map(waitForExit));
    if (nextEnv !== null && (await readFile(nextEnvPath, "utf8").catch(() => null)) !== nextEnv) {
      await writeFile(nextEnvPath, nextEnv, "utf8");
    }
    await rm(dir, { recursive: true, force: true });
  };

  try {
    children.push(
      spawnLogged("runtime", process.execPath, ["--import", "tsx", "src/index.ts"], {
        cwd: join(REPO_ROOT, "apps", "runtime"),
        env,
      })
    );
    await waitForHttp(`${runtimeUrl}/health`, "runtime");

    children.push(
      spawnLogged("web", join(REPO_ROOT, "apps", "web", "node_modules", ".bin", "next"), [
        "dev",
        "--port",
        String(webPort),
      ], { cwd: join(REPO_ROOT, "apps", "web"), env })
    );
    await waitForHttp(webUrl, "web", 120_000);

    const instances = await listInstances(runtimeUrl, internalToken);

    return {
      runtimeUrl,
      webUrl,
      overlayUrl(instanceId) {
        const instance = instances.find((i) => i.id === instanceId);
        if (!instance) throw new Error(`No seeded instance ${instanceId}`);
        return `${webUrl}/overlay/${instance.id}/${instance.overlayToken}`;
      },
      async start(instanceId) {
        await post(runtimeUrl, internalToken, `/instances/${instanceId}/platform`, {
          type: "start",
        });
      },
      async inject(instanceId, userLogin, text) {
        await post(runtimeUrl, internalToken, `/instances/${instanceId}/platform`, {
          type: "injectChatMessage",
          userLogin,
          text,
        });
      },
      async press(instanceId, controlId, value = null) {
        return post<{ handled: boolean }>(
          runtimeUrl,
          internalToken,
          `/instances/${instanceId}/control`,
          { controlId, value }
        );
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function listInstances(runtimeUrl: string, token: string): Promise<Instance[]> {
  const res = await fetch(`${runtimeUrl}/instances`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { instances: Instance[] };
  return body.instances;
}

async function post<T>(
  runtimeUrl: string,
  token: string,
  path: string,
  payload: unknown
): Promise<T> {
  const res = await fetch(`${runtimeUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) {
    throw new Error(`POST ${path} failed: ${body.error ?? res.status}`);
  }
  return body as T;
}

/**
 * Child output is prefixed and forwarded rather than swallowed. A harness that hides the
 * servers' logs turns "the overlay never rendered" into a silent timeout, which is the same
 * class of unfalsifiable failure the tests below exist to rule out.
 */
function spawnLogged(
  label: string,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): ChildProcess {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const forward = (stream: NodeJS.ReadableStream) => {
    stream.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split("\n")) {
        if (line.trim()) console.error(`[${label}] ${line}`);
      }
    });
  };
  forward(child.stdout!);
  forward(child.stderr!);
  child.on("error", (err) => console.error(`[${label}] failed to spawn: ${err.message}`));
  return child;
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
}

async function waitForHttp(url: string, label: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "never responded";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${label} never came up at ${url} (${lastError})`);
}

/**
 * Asks the OS for a port instead of hardcoding one. The alternative loses an hour to a
 * leftover listener answering for a *different* runtime — a boot log and an HTTP response
 * from two processes reads exactly like a config bug that does not exist.
 */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    // Every interface, not just IPv4: a port free on one family and taken on the other is
    // exactly the leftover-listener confusion this exists to avoid.
    server.listen(0, () => {
      const address = server.address();
      if (typeof address === "string" || address === null) {
        fail(new Error("could not read an ephemeral port"));
        return;
      }
      server.close(() => done(address.port));
    });
  });
}
