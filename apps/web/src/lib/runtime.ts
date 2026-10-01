import "server-only";
import type { ControlValue } from "@goofs/goof-sdk";
import type {
  CreateContext,
  DeleteImpact,
  GenerationJob,
  InstanceSnapshot,
  LibraryGoofSummary,
  PlatformAction,
  PlatformId,
  SubmittedScenario,
  ToolEventView,
  VersionSummary,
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
  const { provider, placeholder, platforms } = await call<CreateContext & { ok: true }>(
    "/goofs/new"
  );
  return { provider, placeholder, platforms };
}

/**
 * Starts a generation. Returns as soon as the job exists — the work outlives this request by
 * minutes, so the caller polls {@link fetchGenerationJob} rather than waiting on a response.
 */
export async function startGeneration(
  streamerId: string,
  description: string,
  override = false,
  scenarios: SubmittedScenario[] = [],
  platforms?: PlatformId[]
): Promise<GenerationJob> {
  const { job } = await call<{ job: GenerationJob }>("/goofs", {
    method: "POST",
    body: JSON.stringify({ streamerId, description, override, scenarios, platforms }),
  });
  return job;
}

/**
 * One poll of a running (or recently finished) generation: the job, plus the tool rows its
 * agent loop has written so far.
 *
 * Both in one response, because both are the same run and the screen is waiting on both: a
 * second call for the steps would be a second round trip on a poll that already happens every
 * couple of seconds. `toolEvents` is `[]` on a v1 run, or one that has not reached its first
 * round — an empty list is "no steps yet", not an error.
 *
 * `streamerId` is not decoration: the runtime resolves the job *through* it, and answers 404 for
 * one that belongs to somebody else. It comes from the session, which is why this is a required
 * argument rather than something the call site can forget.
 */
export async function fetchGenerationJob(
  streamerId: string,
  jobId: string
): Promise<{ job: GenerationJob; toolEvents: ToolEventView[] }> {
  return call<{ job: GenerationJob; toolEvents: ToolEventView[] }>(
    `/goofs/jobs/${encodeURIComponent(jobId)}?streamerId=${encodeURIComponent(streamerId)}`
  );
}

/**
 * Stops a running generation. The runtime unwinds the run loop at the next phase boundary,
 * so any vendor call already in flight still finishes on the vendor side and bills for its
 * tokens — but the next round never starts.
 *
 * Returns the runtime's status as `{ ok, status }`: 200 means the signal was sent, 404 means
 * the job is unknown or owned by another streamer (both surface the same), 409 means it had
 * already finished. The screen polls through all three: 200/409 both mean "stop the polling",
 * 404 means the runtime forgot the job and the screen should restart from the description.
 */
export async function cancelGeneration(
  streamerId: string,
  jobId: string
): Promise<{ ok: boolean; status: number }> {
  try {
    await call<{ ok: true }>(
      `/goofs/jobs/${encodeURIComponent(jobId)}?streamerId=${encodeURIComponent(streamerId)}`,
      { method: "DELETE" }
    );
    return { ok: true, status: 200 };
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    // 404 and 409 are both "stop polling" outcomes from the screen's point of view.
    return { ok: status === 200, status };
  }
}

// --- Library, versions, forking, step 13 --------------------------------------------------

export async function fetchLibrary(streamerId: string): Promise<LibraryGoofSummary[]> {
  const { goofs } = await call<{ goofs: LibraryGoofSummary[] }>(
    `/library?streamerId=${encodeURIComponent(streamerId)}`
  );
  return goofs;
}

export async function installLibraryGoof(
  definitionId: string,
  streamerId: string
): Promise<{ instanceId: string; version: number; alreadyInstalled: boolean }> {
  return call(`/library/${encodeURIComponent(definitionId)}/install`, {
    method: "POST",
    body: JSON.stringify({ streamerId }),
  });
}

export interface VersionsView {
  definitionId: string;
  pinnedVersion: number;
  visibility: string;
  forkedFrom: { definitionId: string; version: number } | null;
  canRevise: boolean;
  versions: VersionSummary[];
}

export async function fetchVersions(instanceId: string): Promise<VersionsView> {
  return call<VersionsView & { ok: true }>(
    `/instances/${encodeURIComponent(instanceId)}/versions`
  );
}

/** Step 13: revise the goof this instance runs. Returns the job to poll (as generation does). */
export async function startRevision(
  instanceId: string,
  feedback: string
): Promise<GenerationJob> {
  const { job } = await call<{ job: GenerationJob }>(
    `/instances/${encodeURIComponent(instanceId)}/revise`,
    { method: "POST", body: JSON.stringify({ feedback }) }
  );
  return job;
}

export async function repinInstance(
  instanceId: string,
  version: number,
  options: { definitionId?: string; resetState?: boolean } = {}
): Promise<{ snapshot: InstanceSnapshot }> {
  return call(`/instances/${encodeURIComponent(instanceId)}/version`, {
    method: "POST",
    body: JSON.stringify({ version, ...options }),
  });
}

/** "Customize" a library goof: fork it to a private definition and repin this instance to v1. */
export async function forkInstance(
  instanceId: string
): Promise<{ definitionId: string; version: number }> {
  return call(`/instances/${encodeURIComponent(instanceId)}/fork`, { method: "POST" });
}

/** What deleting this instance would destroy — drives the confirm dialog's wording. */
export async function fetchDeleteImpact(instanceId: string): Promise<DeleteImpact> {
  const { impact } = await call<{ impact: DeleteImpact }>(
    `/instances/${encodeURIComponent(instanceId)}/delete-impact`
  );
  return impact;
}

/** Delete a streamer's installation. A private definition with no instance left goes too. */
export async function deleteInstance(
  instanceId: string
): Promise<{ deletedDefinition: boolean }> {
  return call(`/instances/${encodeURIComponent(instanceId)}`, { method: "DELETE" });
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
