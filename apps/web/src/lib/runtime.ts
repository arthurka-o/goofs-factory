import "server-only";
import type { ControlValue } from "@goofs/goof-sdk";
import type {
  CreateContext,
  GenerationJob,
  InstanceSnapshot,
  PlatformAction,
  SubmittedScenario,
} from "@goofs/types";
import { env } from "./env";

/**
 * Server-side client for the runtime's internal API.
 *
 * The browser never talks to the runtime directly for anything privileged: control actions
 * go browser -> Next API route -> here, with the internal token attached server-side. That
 * keeps the token out of the client bundle and the overlay gate in one place.
 */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${env.runtimeUrl}${path}`, {
    ...init,
    headers: {
      ...init?.headers,
      authorization: `Bearer ${env.internalApiToken}`,
      "content-type": "application/json",
    },
    cache: "no-store",
  });

  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) {
    throw new RuntimeApiError(body.error ?? `Runtime returned ${res.status}`, res.status);
  }
  return body as T;
}

export class RuntimeApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export async function fetchSnapshot(instanceId: string): Promise<InstanceSnapshot> {
  const { snapshot } = await call<{ snapshot: InstanceSnapshot }>(
    `/instances/${encodeURIComponent(instanceId)}/snapshot`
  );
  return snapshot;
}

export async function dispatchControl(
  instanceId: string,
  controlId: string,
  value: ControlValue
): Promise<{ handled: boolean }> {
  return call(`/instances/${encodeURIComponent(instanceId)}/control`, {
    method: "POST",
    body: JSON.stringify({ controlId, value }),
  });
}

export async function dispatchPlatformAction(
  instanceId: string,
  action: PlatformAction
): Promise<{ snapshot: InstanceSnapshot }> {
  return call(`/instances/${encodeURIComponent(instanceId)}/platform`, {
    method: "POST",
    body: JSON.stringify(action),
  });
}

/**
 * What the describe screen shows before anything is typed: which vendor is configured, and a
 * description known to work. One call because both come from the runtime and neither is worth
 * a round trip of its own.
 */
export async function fetchCreateContext(): Promise<CreateContext> {
  const { provider, placeholder } = await call<CreateContext & { ok: true }>("/goofs/new");
  return { provider, placeholder };
}

/**
 * Starts a generation. Returns as soon as the job exists — the work outlives this request by
 * minutes, so the caller polls {@link fetchGenerationJob} rather than waiting on a response.
 */
export async function startGeneration(
  streamerId: string,
  description: string,
  override = false,
  scenarios: SubmittedScenario[] = []
): Promise<GenerationJob> {
  const { job } = await call<{ job: GenerationJob }>("/goofs", {
    method: "POST",
    body: JSON.stringify({ streamerId, description, override, scenarios }),
  });
  return job;
}

export async function fetchGenerationJob(jobId: string): Promise<GenerationJob> {
  const { job } = await call<{ job: GenerationJob }>(
    `/goofs/jobs/${encodeURIComponent(jobId)}`
  );
  return job;
}

/** Proxied rather than fetched cross-origin, so module loading needs no CORS. */
export async function fetchViewChunk(
  instanceId: string,
  bundleHash: string
): Promise<Response> {
  return fetch(
    `${env.runtimeUrl}/instances/${encodeURIComponent(instanceId)}/view/${encodeURIComponent(bundleHash)}`,
    {
      headers: { authorization: `Bearer ${env.internalApiToken}` },
      cache: "no-store",
    }
  );
}
