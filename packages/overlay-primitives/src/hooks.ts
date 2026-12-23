import { useEffect, useMemo, useState } from "react";
import type { JsonValue } from "@goofs/goof-sdk/json";
import type { QualityTier, SceneBackendKind, SceneSummary } from "@goofs/goof-sdk/scene";
import type { OverlayTokens } from "@goofs/goof-sdk/tokens";
import { defaultTokens } from "./tokens.js";
import { useOverlay } from "./context.js";

export function useGoofState<S = JsonValue>(): Readonly<S> {
  const { snapshot } = useOverlay();
  return snapshot.state as Readonly<S>;
}

export function useViewport(): { width: number; height: number; dpr: number } {
  const { snapshot } = useOverlay();
  return snapshot.viewport;
}

export function useTheme(): OverlayTokens {
  const { snapshot } = useOverlay();
  return snapshot.theme ?? defaultTokens;
}

export interface AssetState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly url?: string;
  readonly error?: string;
}

let requestCounter = 0;

function nextRequestId(): number {
  requestCounter += 1;
  return requestCounter;
}

/** Fetches manifest asset bytes over the bridge and keeps the blob URL alive while mounted. */
export function useAsset(id: string): AssetState {
  const { bridge } = useOverlay();
  const [state, setState] = useState<AssetState>({ status: "idle" });

  useEffect(() => {
    if (!id) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    let objectUrl: string | undefined;
    setState({ status: "loading" });
    const requestId = nextRequestId();
    void bridge
      .request({ tag: "asset.request", requestId, assetId: id }, 10000)
      .then((response) => {
        if (cancelled) return;
        if (!response || response.tag !== "asset.data") {
          setState({ status: "error", error: "timeout" });
          return;
        }
        if (!response.bytes) {
          setState({ status: "error", error: response.error ?? "not_found" });
          return;
        }
        const blob = new Blob([response.bytes], { type: response.mime ?? "application/octet-stream" });
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", url: objectUrl });
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bridge, id]);

  return state;
}

export interface AudioOptions {
  readonly volume?: number;
  readonly loop?: boolean;
  readonly fadeMs?: number;
}

export interface AudioResult {
  readonly ok: boolean;
  readonly code?: string;
}

export interface AudioApi {
  play(cue: string, options?: AudioOptions): Promise<AudioResult>;
  stop(cue?: string): Promise<void>;
  setVolume(cue: string, volume: number): Promise<void>;
}

/** Proxy to the host audio engine. The iframe never touches WebAudio. */
export function useAudio(): AudioApi {
  const { bridge } = useOverlay();
  return useMemo<AudioApi>(() => {
    const call = async (
      op: "play" | "stop" | "volume",
      cue: string,
      options?: AudioOptions,
    ): Promise<AudioResult> => {
      const requestId = nextRequestId();
      const response = await bridge.request(
        {
          tag: "audio",
          op,
          requestId,
          cue,
          volume: options?.volume,
          loop: options?.loop,
          fadeMs: options?.fadeMs,
        },
        10000,
      );
      if (!response || response.tag !== "audio") return { ok: false, code: "unsupported" };
      return { ok: response.result?.ok ?? false, code: response.result?.code };
    };
    return {
      play: (cue, options) => call("play", cue, options),
      stop: (cue) => call("stop", cue ?? "").then(() => undefined),
      setVolume: (cue, volume) => call("volume", cue, { volume }).then(() => undefined),
    };
  }, [bridge]);
}

export interface SceneState {
  readonly status: "ready" | "degraded" | "context-lost" | "unavailable";
  readonly tier: QualityTier | null;
  readonly backend: SceneBackendKind | null;
  readonly summary?: SceneSummary;
}

/** Scene status of one scene id. The shell owns the renderer and reports the summary. */
export function useScene(sceneId: string): SceneState {
  const { bridge } = useOverlay();
  const [summary, setSummary] = useState<SceneSummary | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = bridge.onMessage((message) => {
      if (message.tag !== "scene.summary") return;
      if (message.sceneId !== sceneId) return;
      setSummary(message.summary);
    });
    return unsubscribe;
  }, [bridge, sceneId]);

  return useMemo<SceneState>(() => {
    if (!summary) {
      return { status: "unavailable", tier: null, backend: null };
    }
    const lost = summary.contextLosses > summary.recoveries;
    const degraded = summary.backend === "canvas2d" || summary.qualityTier === "potato";
    return {
      status: lost ? "context-lost" : degraded ? "degraded" : "ready",
      tier: summary.qualityTier,
      backend: summary.backend,
      summary,
    };
  }, [summary]);
}
