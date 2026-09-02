/**
 * The system map: every part that carries a message, and every wire between them.
 *
 * Data, like the control panel's guide entries — for the same reason. The panel's guide
 * annotates the *product*; this describes the *plumbing*, which is the half a streamer never
 * sees and the half that is hard to hold in your head. Nothing here may name a goof: this
 * file describes the platform, and a goof appears only as the tenant lane it runs in.
 *
 * Line numbers are omitted throughout on purpose — they rot. File and symbol names do not.
 */

/**
 * A lane is a **trust and process boundary**, not a folder. Two things in the same lane can
 * call each other directly; anything crossing lanes has a transport, and that transport is
 * where the interesting decisions live.
 */
export type Lane = "browser" | "web" | "runtime" | "goof" | "store" | "outside";

export const LANES: Record<Lane, { label: string; sub: string; blurb: string }> = {
  browser: {
    label: "Browser",
    sub: "OBS Browser Source · the streamer's panel",
    blurb:
      "Two very different clients that happen to speak the same two protocols. Neither may hold a privileged credential, so neither ever talks to the runtime's API directly.",
  },
  web: {
    label: "Next.js app",
    sub: "apps/web · port 3000",
    blurb:
      "Serves both HTML shells, gates the overlay token, and is the only place the internal API token is attached. It owns no goof state — everything it shows it fetched or read.",
  },
  runtime: {
    label: "Runtime process",
    sub: "apps/runtime · port 4001 · tsx",
    blurb:
      "Where goofs actually run. Owns the in-memory working copy of every instance, the compiled bundle cache, the chat source, the speech director, and the only WebSocket publisher.",
  },
  goof: {
    label: "Goof bundle",
    sub: "generated code, in-process today",
    blurb:
      "Its own lane despite sharing the runtime's process: it is the untrusted tenant. It reaches the platform only through the one context object handed to `start(goof)` — no imports, no registries, no globals. That is what makes the future isolate a swap rather than a rewrite.",
  },
  store: {
    label: "Disk",
    sub: "SQLite (WAL) · cache dir · media",
    blurb:
      "One SQLite file held open by both processes. Everything else on disk is derived and disposable — delete the cache and it rebuilds from the version rows.",
  },
  outside: {
    label: "Outside world",
    sub: "vendors, behind provider interfaces",
    blurb:
      "Reached only by a primitive. No vendor's name or vocabulary appears outside packages/tts and packages/llm, which is what keeps switching vendors a config change.",
  },
};

export interface MapNode {
  id: string;
  lane: Lane;
  title: string;
  /** One line: what this part is responsible for. */
  role: string;
  files: string[];
  /** Only when the reason isn't obvious from the role. */
  note?: string;
}

export const NODES: MapNode[] = [
  {
    id: "panel",
    lane: "browser",
    title: "Control panel",
    role: "Renders whatever the instance publishes; sends presses; subscribes read-only.",
    files: [
      "app/control/[instanceId]/ControlPanel.tsx",
      "ActionDeck.tsx",
      "TwitchChat.tsx",
      "Panes.tsx",
    ],
    note: "Knows the eight control kinds and nothing about any goof.",
  },
  {
    id: "overlayhost",
    lane: "browser",
    title: "Overlay host",
    role: "Fetches the compiled view chunk, mounts it, feeds it state, owns the audio graph.",
    files: ["app/overlay/[instanceId]/[token]/OverlayClient.tsx", "overlayAudio.ts"],
    note: "Holds state in refs, not React state — a second reconciliation per push would cost the streamer frames.",
  },
  {
    id: "viewchunk",
    lane: "browser",
    title: "Compiled view chunk",
    role: "The goof's own view, as browser ESM with its own React root and React copy.",
    files: ["<cache>/view.mjs", "loader.ts VIEW_ENTRY_SOURCE"],
    note: "Its own React copy because hooks break across two React instances, and SpeakingAvatar uses hooks.",
  },
  {
    id: "pages",
    lane: "web",
    title: "Server components",
    role: "Read instance rows straight from SQLite, check the overlay token, fetch the snapshot.",
    files: ["app/control/[instanceId]/page.tsx", "app/overlay/[instanceId]/[token]/page.tsx"],
    note: "404 rather than 403 on a bad token: no reason to confirm the instance exists.",
  },
  {
    id: "apiroutes",
    lane: "web",
    title: "API routes",
    role: "Browser-facing endpoints for control dispatch, platform actions, snapshots, uploads.",
    files: [
      "app/api/instances/[id]/control/route.ts",
      "app/api/instances/[id]/platform/route.ts",
      "app/overlay/[instanceId]/[token]/view/[hash]/route.ts",
    ],
    note: "The control route validates that controlId is a string — never that it was declared.",
  },
  {
    id: "runtimeclient",
    lane: "web",
    title: "lib/runtime.ts",
    role: "The only code that attaches the internal API token. Server-only by import.",
    files: ["lib/runtime.ts"],
    note: "One file means one gate. The token never reaches a client bundle.",
  },
  {
    id: "express",
    lane: "runtime",
    title: "Internal HTTP API",
    role: "Control dispatch, platform actions, snapshots, view chunks — all behind a bearer check.",
    files: ["httpServer.ts"],
    note: "/tts/:file sits above the token check on purpose: an <audio> element cannot send a header.",
  },
  {
    id: "ws",
    lane: "runtime",
    title: "WebSocket server",
    role: "Per-instance subscriber sets. The runtime publishes; clients never send.",
    files: ["wsServer.ts"],
    note: "Keyed by goofInstanceId, not streamerId — keying by streamer capped the first build at one goof.",
  },
  {
    id: "manager",
    lane: "runtime",
    title: "GoofManager",
    role: "Every instance on this process, plus one compiled module per bundle hash.",
    files: ["goof/manager.ts"],
    note: "Assembles the snapshot both clients fetch, and resumes what was running at boot.",
  },
  {
    id: "instance",
    lane: "runtime",
    title: "GoofInstanceRuntime",
    role: "One running instance: lifecycle, durable writes, broadcast throttle.",
    files: ["goof/instance.ts"],
    note: "The unit is the instance. Nothing in the file knows what any goof does.",
  },
  {
    id: "loader",
    lane: "runtime",
    title: "Bundle loader",
    role: "Shape check, banned-API lint, two esbuild passes, dynamic import.",
    files: ["goof/loader.ts"],
    note: "Compilation is a precondition of storage — a version row that exists is compilable.",
  },
  {
    id: "context",
    lane: "runtime",
    title: "createGoofContext",
    role: "Builds the single object a goof is given, and the handle the platform keeps.",
    files: ["platform-primitives/src/context.ts"],
    note: "One context per instance. This is the whole capability surface a goof has.",
  },
  {
    id: "persistence",
    lane: "runtime",
    title: "InstancePersistence",
    role: "One writer for everything durable, across both tables that hold it.",
    files: ["goof/persistence.ts"],
    note: "Coalesce what the goof drives; write through what a human drives and another process reads.",
  },
  {
    id: "chat",
    lane: "runtime",
    title: "ChatSourceRouter",
    role: "The ChatSource every goof actually holds; forwards to simulated or Twitch.",
    files: ["chatSource/router.ts", "simulated.ts", "twitch.ts"],
    note: "Swapping mode never restarts a goof or moves its handler registrations.",
  },
  {
    id: "speech",
    lane: "runtime",
    title: "SpeechDirector",
    role: "Channel policy, voice alias resolution, synthesis, audio storage, delivery.",
    files: ["platform-primitives/src/tts.ts", "packages/tts/*"],
    note: "Five channels, one in flight per speaker, newest-first, drop rather than queue.",
  },
  {
    id: "bundle",
    lane: "goof",
    title: "start(goof)",
    role: "The bundle's logic.ts default export, called once per instance with its own context.",
    files: ["goofs/<name>/logic.ts"],
    note: "Holds no module state, so one compiled definition serves many instances.",
  },
  {
    id: "view",
    lane: "goof",
    title: "view.tsx",
    role: "The goof's view, composed from the graphics library and given { state, controls }.",
    files: ["goofs/<name>/view.tsx"],
    note: "Optional. A goof with no overlay presence is legitimate.",
  },
  {
    id: "sqlite",
    lane: "store",
    title: "goofs.db",
    role: "Definitions, immutable versions, instances, state snapshots.",
    files: ["data/goofs.db", "packages/db/src/schema.ts"],
    note: "WAL, because the web app and the runtime both hold it open.",
  },
  {
    id: "cache",
    lane: "store",
    title: ".goof-cache",
    role: "Compiled logic.mjs and view.mjs, addressed by compiler fingerprint then bundle hash.",
    files: ["apps/runtime/.goof-cache/<fingerprint>/<hash>/"],
    note: "Disposable. The fingerprint is derived from the entry sources, so it cannot be forgotten.",
  },
  {
    id: "media",
    lane: "store",
    title: "Media on disk",
    role: "Synthesized speech and streamer uploads, both served over HTTP.",
    files: ["data/tts/<uuid>.wav", "data/uploads/"],
  },
  {
    id: "twitch",
    lane: "outside",
    title: "Twitch",
    role: "Chat over EventSub, and the site's only sign-in (one OAuth grant covers both). Verified against a real Twitch app; sendMessage is the one part still unexercised.",
    files: ["chatSource/twitch.ts", "app/api/auth/twitch/*", "lib/auth.ts"],
  },
  {
    id: "ttsvendor",
    lane: "outside",
    title: "TTS provider",
    role: "Resolved once at boot behind TtsProvider. Silent by default, so the path always runs.",
    files: ["packages/tts/src/index.ts"],
  },
  {
    id: "llmvendor",
    lane: "outside",
    title: "LLM provider",
    role: "Live inference for llm-enabled goofs, and plausible dry-mode chatter.",
    files: ["packages/llm/src/index.ts"],
  },
];

export interface MapEdge {
  from: string;
  to: string;
  /** How the message physically travels. The lane crossing is the point. */
  transport: string;
  payload: string;
  /** The decision this wire encodes, when there is one. */
  why?: string;
}

export const EDGES: MapEdge[] = [
  {
    from: "panel",
    to: "apiroutes",
    transport: "fetch · same origin",
    payload: "{ controlId, value } · PlatformAction · multipart upload",
    why: "Same-origin so the panel carries no credential of its own — the session cookie rides along, and the API route checks it (and instance ownership) before attaching the internal token for the one hop to the runtime.",
  },
  {
    from: "apiroutes",
    to: "runtimeclient",
    transport: "in-process call",
    payload: "the same body, unvalidated against any list of controls",
    why: "The route's only job is shape: a closed union here would be the first build's mistake one layer up.",
  },
  {
    from: "runtimeclient",
    to: "express",
    transport: "HTTP + Authorization: Bearer INTERNAL_API_TOKEN",
    payload: "POST /instances/:id/control · /platform · GET /snapshot · /view/:hash",
    why: "The browser never holds this token. One file attaches it, so the gate is one place rather than every caller's habit.",
  },
  {
    from: "express",
    to: "manager",
    transport: "in-process call",
    payload: "instanceId, then the action",
    why: "409 before dispatch if the instance is not running — a press with nothing to receive it is an error, not a silent drop.",
  },
  {
    from: "manager",
    to: "loader",
    transport: "in-process call, once per bundle hash",
    payload: "version.files",
    why: "One compiled module shared by every instance running that code; the cache key includes how the platform compiles, not just what.",
  },
  {
    from: "manager",
    to: "instance",
    transport: "construction, once per instance",
    payload: "instance row, definition row, version row, compiled bundle",
  },
  {
    from: "instance",
    to: "context",
    transport: "createGoofContext(deps)",
    payload: "chat source, capabilities, rehydrated state, control values, pool, TTS provider, callbacks",
    why: "Capabilities are passed in, never imported. A module-level registry could not survive an isolate boundary and could not serve two streamers at once.",
  },
  {
    from: "context",
    to: "bundle",
    transport: "start(goof) — one call, one argument",
    payload: "the entire capability surface: chat, pool, tts, audio, state, controls, llm, log",
    why: "The goof's only door. Everything it may do arrives here or not at all.",
  },
  {
    from: "bundle",
    to: "context",
    transport: "method calls on that same object",
    payload: "state.publish, controls.declare, tts.speak, chat.send, pool.create, log",
  },
  {
    from: "context",
    to: "instance",
    transport: "callbacks (onStateChange, onControlsChange, onPoolChange, onSpeech, onLog)",
    payload: "the goof's opaque state blob, its control list, its pools, one line of speech",
    why: "Every durable callback is the same three steps in the same order: mirror into memory, hand the change to the one writer, fan out if visible.",
  },
  {
    from: "instance",
    to: "persistence",
    transport: "durable.update(patch)",
    payload: "version/data/controls/pool · controlValues/voiceBindings/running",
    why: "Callers say what changed; where it lands and how urgently is declared once, in a table.",
  },
  {
    from: "persistence",
    to: "sqlite",
    transport: "better-sqlite3, coalesced 250ms or immediate",
    payload: "goof_state_snapshots upsert · goof_instances update",
    why: "A chatty goof must not turn every chat message into a disk write; a human-driven flag another process reads must not be stale.",
  },
  {
    from: "instance",
    to: "ws",
    transport: "broadcast(instanceId, event)",
    payload: "state · controls · lifecycle · speech · audio · audioStop · log",
    why: "State pushes are throttled to ~frame rate on a leading edge: the first is instant, the rest collapse.",
  },
  {
    from: "ws",
    to: "panel",
    transport: "WebSocket frame · ws://…/goof/:instanceId",
    payload: "the same envelope every subscriber gets",
    why: "Read-only subscription. The runtime is the only publisher, so there is no client-authored state anywhere.",
  },
  {
    from: "ws",
    to: "overlayhost",
    transport: "WebSocket frame · ws://…/goof/:instanceId",
    payload: "state, speech, and audio events",
    why: "OBS reloads its Browser Source, so the overlay also fetches a REST snapshot on open — push-only sync cannot work.",
  },
  {
    from: "overlayhost",
    to: "apiroutes",
    transport: "dynamic import() of a content-addressed URL",
    payload: "/overlay/:id/:token/view/:hash",
    why: "Proxied through Next rather than fetched from the runtime, so the token gate stays in one place and a module import needs no CORS.",
  },
  {
    from: "apiroutes",
    to: "cache",
    transport: "runtime sendFile, via the internal API",
    payload: "view.mjs",
    why: "The hash in the path means the URL changes exactly when the code does — a Browser Source's aggressive caching becomes an asset.",
  },
  {
    from: "overlayhost",
    to: "viewchunk",
    transport: "mount(container, { audio })",
    payload: "the audio bridge, then render({ state, controls }) per push",
    why: "Capability passing on the view side too: the bridge is installed into the chunk's module scope, not read off a window global.",
  },
  {
    from: "overlayhost",
    to: "express",
    transport: "HTTP · <audio src> · no token, CORS *",
    payload: "GET /tts/:file",
    why: "An audio element cannot send a header, and the analyser reads a tainted cross-origin stream as pure silence — audible speech, motionless avatar, no error anywhere.",
  },
  {
    from: "pages",
    to: "sqlite",
    transport: "direct read, same file, different process",
    payload: "goof_instances row: overlayToken, themeOverrides",
    why: "The token check happens before any runtime call, so a wrong token costs nothing.",
  },
  {
    from: "pages",
    to: "runtimeclient",
    transport: "in-process call during render",
    payload: "GET /instances/:id/snapshot",
    why: "Server-rendered from the live snapshot, so the first paint is not empty.",
  },
  {
    from: "chat",
    to: "context",
    transport: "onMessage fan-out, through the instance's content filter",
    payload: "ChatMessage — id, userId, userLogin, displayName, text, timestamp, source",
    why: "The goof holds the router, not a concrete source, so dry and live are indistinguishable to it — `source` says which connection delivered a message, never what kind of thing it is. The filter is wired in and passes everything through.",
  },
  {
    from: "twitch",
    to: "chat",
    transport: "EventSub over WebSocket",
    payload: "channel.chat.message, parsed into ChatMessage",
    why: "Run against a real Twitch app: subscription confirmed, real messages received. IRC is on Twitch's deprecation path, which is why this is EventSub and not tmi.js.",
  },
  {
    from: "speech",
    to: "ttsvendor",
    transport: "TtsProvider.synthesize({ text, voiceId })",
    payload: "text and a resolved provider voice id, or undefined for the provider's default",
    why: "Resolved at synthesis time, not queue time, so rebinding a voice affects anything still pending.",
  },
  {
    from: "speech",
    to: "media",
    transport: "writeFileSync",
    payload: "<uuid>.<ext> under data/tts",
    why: "Storage is the platform's, so adding a provider never means reimplementing file handling.",
  },
  {
    from: "context",
    to: "llmvendor",
    transport: "LlmProvider.generateText / .generateObject",
    payload: "prompt, system, max output tokens",
    why: "Metered per instance. The goof never names a model.",
  },
  {
    from: "instance",
    to: "sqlite",
    transport: "onMetered -> recordUsage",
    payload: "one goof_usage_events row per metered call: kind, vendor, model, characters or tokens",
    why: "Written straight through rather than coalesced like state — a metered call is already rate-limited by the channel budget, and a billing row lost to a crash costs more than the write it saved. The row keeps no foreign keys, so deleting a goof cannot erase what it spent.",
  },
];

export function nodesInLane(lane: Lane): MapNode[] {
  return NODES.filter((node) => node.lane === lane);
}

export function nodeTitle(id: string): string {
  return NODES.find((node) => node.id === id)?.title ?? id;
}

export function nodeLane(id: string): Lane {
  return NODES.find((node) => node.id === id)?.lane ?? "runtime";
}

export function edgesFrom(id: string): MapEdge[] {
  return EDGES.filter((edge) => edge.from === id);
}
