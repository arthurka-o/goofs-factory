import "server-only";
import type { ControlValue } from "@goofs/goof-sdk";
import type {
  ChatTurn,
  CreateContext,
  DeleteImpact,
  InstanceSnapshot,
  LibraryGoofSummary,
  PlatformAction,
  PlatformId,
  RunEvent,
  RunJob,
  SubmittedScenario,
  VersionSummary,
} from "@goofs/types";
import { env } from "./env";

/** The internal token stays server-side: privileged calls must reach the runtime through the Next API route, never directly from the browser. */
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

export async function fetchCreateContext(): Promise<CreateContext> {
  const { provider, placeholder, examples, platforms } = await call<CreateContext & { ok: true }>(
    "/goofs/new"
  );
  return { provider, placeholder, examples, platforms };
}

/**
 * Starts a generation. Returns as soon as the job exists — the work outlives this request by
 * minutes, so the caller polls {@link fetchRun} rather than waiting on a response.
 */
export async function startGeneration(
  streamerId: string,
  description: string,
  override = false,
  scenarios: SubmittedScenario[] = [],
  platforms?: PlatformId[]
): Promise<RunJob> {
  const { job } = await call<{ job: RunJob }>("/goofs", {
    method: "POST",
    body: JSON.stringify({ streamerId, description, override, scenarios, platforms }),
  });
  return job;
}

/** `streamerId` must come from the session; the runtime resolves the job through it and answers 404 for a job owned by another streamer. */
export async function fetchRun(
  streamerId: string,
  jobId: string
): Promise<{ job: RunJob; events: RunEvent[] }> {
  return call<{ job: RunJob; events: RunEvent[] }>(
    `/goofs/jobs/${encodeURIComponent(jobId)}?streamerId=${encodeURIComponent(streamerId)}`
  );
}

/** Cancelling does not abort a vendor call already in flight; it completes on the vendor side and still bills for its tokens. */
export async function cancelRun(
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
    return { ok: false, status };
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

/** One message against the goof this instance runs. Returns the job to poll, as a build does. */
export async function sendChat(
  instanceId: string,
  text: string,
  override = false
): Promise<RunJob> {
  const { job } = await call<{ job: RunJob }>(`/instances/${encodeURIComponent(instanceId)}/chat`, {
    method: "POST",
    body: JSON.stringify({ text, override }),
  });
  return job;
}

/** The visible chat so far, oldest first. Tool calls are not part of it. */
export async function fetchChat(instanceId: string): Promise<ChatTurn[]> {
  const { messages } = await call<{ messages: ChatTurn[] }>(
    `/instances/${encodeURIComponent(instanceId)}/chat`
  );
  return messages;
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
