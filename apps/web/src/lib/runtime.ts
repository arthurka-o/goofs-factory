import "server-only";
import type { ControlValue } from "@goofs/goof-sdk";
import type { InstanceSnapshot, PlatformAction } from "@goofs/types";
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
