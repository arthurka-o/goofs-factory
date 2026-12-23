import type { ReactNode } from "react";
import type { JsonValue } from "./json.js";
import type { OverlayTokens } from "./tokens.js";
import type { SceneBatch, SceneMountMessage, SceneSpec, SceneSummary } from "./scene.js";

/** Props a generated view receives. State is the durable projection; controls are read-only. */
export interface ViewProps<S = JsonValue> {
  readonly state: Readonly<S>;
  readonly controls?: Readonly<Record<string, JsonValue>>;
}

export type ViewComponent<S = JsonValue> = (props: ViewProps<S>) => ReactNode;

export interface ViewModule<S = JsonValue> {
  readonly default: ViewComponent<S>;
}

/** Identity helper: it fixes the generic parameters of the view component. */
export function defineView<S = JsonValue>(component: ViewComponent<S>): ViewComponent<S> {
  return component;
}

/** Metadata the sidecar writes next to the compiled view bundle. */
export interface ViewManifest {
  readonly bundleSha256: string;
  readonly bundleBytes: number;
  readonly reactVersion: string;
  readonly primitivesFingerprint: string;
  readonly extensionPins: readonly string[];
  readonly usedPrimitives: readonly string[];
  readonly usedStatePaths: readonly string[];
  readonly usedAssets: readonly string[];
  readonly usedAudioCues: readonly string[];
}

export interface HelloMessage {
  readonly tag: "hello";
  readonly protocol: 1;
  readonly nonce: string;
  readonly theme?: OverlayTokens;
  readonly viewport?: { readonly width: number; readonly height: number; readonly dpr: number };
  readonly capabilities?: readonly string[];
}

export interface StateMessage {
  readonly tag: "state";
  readonly rev: number;
  readonly state: JsonValue;
  readonly controls?: Readonly<Record<string, JsonValue>>;
  readonly theme?: OverlayTokens;
}

export interface ControlsMessage {
  readonly tag: "controls";
  readonly rev: number;
  readonly controls: Readonly<Record<string, JsonValue>>;
}

export interface ResizeMessage {
  readonly tag: "resize";
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export interface ErrorMessage {
  readonly tag: "error";
  readonly phase: "boot" | "render" | "error-boundary" | "unhandled";
  readonly message: string;
  readonly stack?: string;
  readonly componentStack?: string;
}

export interface AudioMessage {
  readonly tag: "audio";
  readonly op: "play" | "stop" | "volume";
  readonly requestId: number;
  readonly cue: string;
  readonly volume?: number;
  readonly loop?: boolean;
  readonly fadeMs?: number;
  readonly result?: {
    readonly ok: boolean;
    readonly code?: "played" | "blocked" | "denied" | "not_found" | "bad_cue" | "rate_limited" | "unsupported";
  };
}

export interface SceneMountEnvelope {
  readonly tag: "scene.mount";
  readonly sceneId: string;
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly z: number;
  readonly fit: "contain" | "cover" | "stretch";
  readonly visible: boolean;
}

export interface SceneSpecEnvelope {
  readonly tag: "scene.spec";
  readonly sceneId: string;
  readonly generation: number;
  readonly spec: SceneSpec;
}

export interface SceneBatchEnvelope {
  readonly tag: "scene.batch";
  readonly sceneId: string;
  readonly generation: number;
  readonly seq: number;
  readonly bytes: ArrayBuffer;
}

export interface SceneSummaryEnvelope {
  readonly tag: "scene.summary";
  readonly sceneId: string;
  readonly summary: SceneSummary;
}

export interface ReadyMessage {
  readonly tag: "ready";
  readonly protocol: 1;
  readonly nonce: string;
  readonly fingerprint: string;
  readonly bundleHash: string;
  readonly usedPrimitives: readonly string[];
  readonly usedAssets: readonly string[];
  readonly usedAudioCues: readonly string[];
}

export interface AssetRequestMessage {
  readonly tag: "asset.request";
  readonly requestId: number;
  readonly assetId: string;
}

/** Asset bytes travel over the port. The frozen tag set had no reply, so `asset.data` was added. */
export interface AssetMessage {
  readonly tag: "asset.data";
  readonly requestId: number;
  readonly assetId: string;
  readonly mime?: string;
  readonly bytes?: ArrayBuffer;
  readonly error?: string;
}

export type HostToViewMessage =
  | HelloMessage
  | StateMessage
  | ControlsMessage
  | ResizeMessage
  | ErrorMessage
  | AudioMessage
  | SceneMountEnvelope
  | SceneSpecEnvelope
  | SceneBatchEnvelope
  | SceneSummaryEnvelope
  | AssetMessage;

export type ViewToHostMessage =
  | ReadyMessage
  | ErrorMessage
  | AudioMessage
  | SceneMountEnvelope
  | SceneSpecEnvelope
  | SceneBatchEnvelope
  | SceneSummaryEnvelope
  | AssetRequestMessage;

/** Every tag the host and the view share. */
export const VIEW_MESSAGE_TAGS = [
  "hello",
  "state",
  "controls",
  "resize",
  "ready",
  "error",
  "audio",
  "scene.mount",
  "scene.spec",
  "scene.batch",
  "scene.summary",
  "asset.request",
  "asset.data",
] as const;

export type ViewMessageTag = (typeof VIEW_MESSAGE_TAGS)[number];
