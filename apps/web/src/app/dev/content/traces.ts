import type { Lane } from "./map";

/**
 * Traces: one message followed all the way through, hop by hop.
 *
 * The map says what talks to what. A trace answers the harder question — *in what order, and
 * what changes on the way*. Each step names the lane it runs in, so a lane change is the
 * visible thing on the page: that is where a transport, a gate, or a serialization boundary
 * sits, and it is the part that is hard to keep in your head.
 *
 * `status` carries the same distinction the panel's guide makes and for the same reason: a
 * step that has genuinely executed is a different claim from one that merely typechecks.
 */

export type StepStatus = "verified" | "partial" | "written";

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  verified: "runs today",
  partial: "partly proven",
  written: "never run",
};

export interface TraceStep {
  lane: Lane;
  title: string;
  /** What happens, and the reasoning that isn't obvious from the code. */
  detail: string;
  /** How control arrived here from the previous step. Omitted on the first. */
  via?: string;
  where?: string;
  code?: string;
  status?: StepStatus;
  /** Something that has actually cost time here. */
  trap?: string;
}

export interface Trace {
  id: string;
  title: string;
  /** The question this trace answers, in the reader's words. */
  question: string;
  blurb: string;
  steps: TraceStep[];
  takeaways: string[];
}

export const TRACES: Trace[] = [
  {
    id: "press",
    title: "A press on the panel",
    question: "I click a button in the panel. What actually happens, and how does the overlay find out?",
    blurb:
      "Two paths leave the click and they are not the same wire: the command travels request/response over HTTP, and the consequence comes back to every subscriber over the socket. Nothing in this trace ever checks that the control exists.",
    steps: [
      {
        lane: "browser",
        title: "The tile fires dispatchControl",
        detail:
          "The deck renders whatever the goof declared, so the press carries an id the panel has never heard of. Valued controls update optimistically first, so typing doesn't wait on a round trip.",
        where: "ActionDeck.tsx · ControlPanel.tsx dispatchControl",
        code: "setValues((prev) => ({ ...prev, [controlId]: value }));\nawait fetch(`/api/instances/${instanceId}/control`, {\n  method: \"POST\",\n  body: JSON.stringify({ controlId, value }),\n});",
        status: "verified",
      },
      {
        lane: "web",
        title: "The API route checks the shape and nothing else",
        detail:
          "It asserts `controlId` is a string. It deliberately does not check the id against the declared list — a grid press arrives as `board:7`, which matches no descriptor, and rejecting it would be the closed-union mistake one layer up.",
        via: "fetch · same origin · no credential",
        where: "app/api/instances/[id]/control/route.ts",
        status: "verified",
      },
      {
        lane: "web",
        title: "lib/runtime.ts attaches the internal token",
        detail:
          "This is the only file that holds it. The browser cannot reach port 4001 with authority of its own, which is why every privileged path has to make this hop, including ones that look like they could go direct.",
        via: "in-process call",
        where: "lib/runtime.ts · dispatchControl",
        code: "const res = await fetch(`${env.runtimeUrl}${path}`, {\n  headers: { authorization: `Bearer ${env.internalApiToken}` },\n  cache: \"no-store\",\n});",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Express verifies the bearer, then requires a running instance",
        detail:
          "A press at a stopped goof is a 409, not a silent no-op: there is no handler registered to receive it, because the context is torn down when an instance stops.",
        via: "HTTP POST /instances/:id/control across the process boundary",
        where: "httpServer.ts · requireInternalToken",
        code: "const runtime = deps.manager.get(req.params.id);\nif (!runtime?.isRunning()) {\n  res.status(409).json({ ok: false, error: \"Goof is not running\" });\n  return;\n}",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "ControlRegistry persists the value, then dispatches",
        detail:
          "In that order, so a handler reading `controls.value(id)` sees the new value. Exact handlers fire first, then every prefix handler whose prefix matches — which is how one declared grid delivers twenty-five distinct ids.",
        via: "manager.get → instance.dispatchControl → handle.dispatchControl",
        where: "platform-primitives/src/controls.ts · dispatch",
        code: "const descriptor = this.descriptors.find(d => d.id === controlId);\n// undefined for \"board:7\" — intended\n\nfor (const [prefix, handlers] of this.prefixes) {\n  if (!controlId.startsWith(prefix)) continue;\n  for (const h of handlers) { h(controlId, value); handled = true; }\n}",
        status: "verified",
      },
      {
        lane: "goof",
        title: "The goof's handler runs",
        detail:
          "Generated code, running in the runtime's process today, reaching the platform only through the context object it was handed at start. It publishes a patch of its own state shape; the platform has no idea what any field means.",
        via: "in-process callback",
        where: "goofs/<name>/logic.ts",
        code: "goof.controls.on(\"reroll\", () => {\n  const viewer = goof.pool.pickRandom(pool);\n  void goof.state.publish({ selected: viewer, lastSpoken: null });\n});",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "publish merges shallowly and calls back once",
        detail:
          "A top-level merge, never deep: a published array replaces the array. A deep merge would index-merge two boards into one that is neither the old nor the new — the specific bug a collection-shaped goof exists to catch.",
        via: "GoofStateHandle.publish",
        where: "platform-primitives/src/state.ts",
        code: "this.current = { ...this.current, ...patch };\nawait this.onChange(this.current);",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The instance mirrors, persists, and fans out — in that order",
        detail:
          "Every durable callback in this file is the same three steps. Where the change lands on disk is not decided here; it is declared once in the persistence table.",
        via: "onStateChange",
        where: "goof/instance.ts",
        code: "onStateChange: (next) => {\n  this.data = next;\n  this.stateVersion += 1;\n  this.durable.update({ version: this.stateVersion, data: next });\n  this.queueStateBroadcast();\n},",
        status: "verified",
      },
      {
        lane: "store",
        title: "The snapshot write is coalesced",
        detail:
          "State is a goof-driven field, so it waits up to 250ms and collapses. Had this press changed a *valued* control instead, that write goes through immediately — a human-driven field the web process reads off the row must never be stale.",
        via: "durable.update → schedule()",
        where: "goof/persistence.ts · FIELDS",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The broadcast is throttled on the leading edge",
        detail:
          "The first push after a press is instant; anything within 33ms collapses into one. An OBS Browser Source re-renders on the same machine encoding the video, so an unthrottled goof would surface as the streamer's dropped frames and they would blame their encoder.",
        via: "queueStateBroadcast",
        where: "goof/instance.ts · wsServer.ts",
        code: "private queueStateBroadcast(): void {\n  if (this.broadcastTimer) { this.queuedState = true; return; }\n  this.broadcastState();          // leading edge\n  this.broadcastTimer = setTimeout(/* ... */, 33);\n}",
        status: "verified",
      },
      {
        lane: "browser",
        title: "Every subscriber of that instance id gets the same envelope",
        detail:
          "The panel, the panel's preview iframe, and the real OBS source are all just subscribers. The panel discards a push older than its current version; the overlay does the same, which is what makes the snapshot-then-subscribe order safe.",
        via: "WebSocket frame · ws://…/goof/:instanceId",
        where: "ControlPanel.tsx · OverlayClient.tsx",
        code: "if (message.version < versionRef.current) return;\nversionRef.current = message.version;\nstateRef.current = message.data;\ndraw();",
        status: "verified",
      },
      {
        lane: "browser",
        title: "Meanwhile the HTTP response returns `handled`",
        detail:
          "The command path answers separately from the consequence path. `handled: false` means nothing was listening for that id, which the panel surfaces rather than swallowing — a press on a control the goof has since stopped handling would otherwise just vanish.",
        via: "the original fetch resolving",
        where: "httpServer.ts · ControlPanel.tsx",
        status: "verified",
      },
    ],
    takeaways: [
      "The command and its consequence travel different wires. Confusing them is the fastest way to misread this system.",
      "No layer between the button and the goof validates the control id against a list. That is the property the whole design is protecting.",
      "The internal token is attached in exactly one file, which is why the browser's request has to detour through the Next app.",
    ],
  },

  {
    id: "start",
    title: "Starting a goof",
    question: "What has to happen between pressing Start and the goof's code running?",
    blurb:
      "The only place generated code is compiled and imported. Everything expensive and everything dangerous happens here, once per bundle hash, before any of it is allowed to execute.",
    steps: [
      {
        lane: "browser",
        title: "The panel sends a platform action",
        detail:
          "Platform controls are a separate channel from goof controls, deliberately: start/stop, reset, dry/live and injection belong to the harness, and mixing them into the same union as a goof's own controls is part of why closing that union felt natural last time.",
        where: "ControlPanel.tsx · packages/types PlatformAction",
        code: "await platform({ type: \"start\" });",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The manager loads three rows",
        detail:
          "The instance, its definition, and the exact version the instance pins. A missing pinned version throws by name rather than failing later in an interesting way; an SDK version mismatch warns on load, because 'needs regeneration' should surface before a stream, not during one.",
        via: "POST /instances/:id/platform → manager.startInstance → load",
        where: "goof/manager.ts",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Compile — or reuse the module already compiled for that hash",
        detail:
          "One compiled module per bundle hash, shared by every instance running that code. Two streamers on one library goof share the code and share nothing else, because the code holds no module state.",
        via: "compiled.get(version.bundleHash) ?? compileBundle(version.files)",
        where: "goof/manager.ts · goof/loader.ts",
        code: "let compiled = this.compiled.get(version.bundleHash);\nif (!compiled) {\n  compiled = await compileBundle(version.files, { cacheRoot: this.deps.cacheRoot });\n  this.compiled.set(version.bundleHash, compiled);\n}",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Shape check, then banned-API lint, then esbuild",
        detail:
          "Both gates sit at the same choke point, before anything is bundled or imported into this process. A bundle that opens its own door to the network or the filesystem must never reach the import. Two builds come out: a Node module for the logic, and a browser ESM chunk for the view.",
        via: "compileBundle",
        where: "goof/loader.ts · packages/codegen/src/rules.ts",
        code: "const lintProblems = lintBundle(files);\nif (lintProblems.length > 0) {\n  throw new BundleCompileError(\"Bundle uses a banned API\", formatProblems(lintProblems));\n}",
        status: "verified",
      },
      {
        lane: "store",
        title: "Artifacts land under compiler fingerprint, then bundle hash",
        detail:
          "The fingerprint identifies *how* a bundle was compiled, derived from the synthesized entry sources themselves so it cannot be forgotten. The bundle hash stays untouched — it is the dedup key, the version's identity and the overlay's chunk URL, none of which should move because the platform changed how it builds.",
        via: "esbuild writing to cacheRoot",
        where: "apps/runtime/.goof-cache/<fingerprint>/<hash>/",
        status: "verified",
        trap: "Keying the cache on the bundle hash alone silently reused stale artifacts when the platform added an export — and `?? []` read the missing export as a valid declaration meaning 'reaches for nothing'.",
      },
      {
        lane: "runtime",
        title: "The loader imports the module and reads four exports",
        detail:
          "`start`, `initialState`, `controls`, `capabilities` — taken from an entry file the loader synthesizes, so the authored bundle keeps exactly the shape the contract describes while the platform gets everything from one module.",
        via: "dynamic import of logic.mjs",
        where: "goof/loader.ts ENTRY_SOURCE",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The instance rehydrates before anything runs",
        detail:
          "A restarted instance gets its own state back from the snapshot table; a fresh one gets a structured *clone* of the declared initial state. The clone matters: that constant is shared by every instance of the definition, so the moment generated code mutates it in place, two streamers would be writing into one object.",
        via: "new GoofInstanceRuntime(...) constructor",
        where: "goof/instance.ts",
        code: "this.data = persisted ? persisted.data : structuredClone(deps.compiled.initialState);",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "createGoofContext builds the one object the goof gets",
        detail:
          "Chat, pool, tts, state, controls, llm, log — plus the declared capability set, read off the compiled bundle rather than the version row, because the code about to run is the authority on what it declared. Undeclared use warns once per instance and withholds nothing. `stats` is declarable here with nothing behind it yet, so a viewer-count goof can say what it reaches for before the provider exists. Every callback the goof registers is wrapped on the way in: a handler that throws, or an async one that rejects, is logged against the instance instead of escaping into the process.",
        via: "in-process construction",
        where: "platform-primitives/src/context.ts",
        code: "const declared = new Set(deps.capabilities ?? ALL_CAPABILITIES);\nconst useCapability = (name) => {\n  if (declared.has(name) || warned.has(name)) return;\n  warned.add(name);\n  deps.onLog(\"warn\", `Used capability \"${name}\" without declaring it`);\n};",
        status: "verified",
      },
      {
        lane: "goof",
        title: "start(goof) runs once",
        detail:
          "It registers handlers and returns; anything it returns as a function is kept as the cleanup to call on teardown. This is the only entry point — there is no second call, no lifecycle hook, and no way for the bundle to reach anything it wasn't handed.",
        via: "compiled.start(handle.context)",
        where: "goofs/<name>/logic.ts",
        status: "verified",
      },
      {
        lane: "store",
        title: "running = true is written through immediately",
        detail:
          "Lifecycle is a persisted property, not a fact about process uptime. Boot resumes whatever this column says, so a stop that never reached disk would come back up running.",
        via: "durable.update({ running: true })",
        where: "goof/persistence.ts FIELDS.running",
        status: "verified",
      },
      {
        lane: "browser",
        title: "Lifecycle event out, fresh snapshot back",
        detail:
          "The socket carries the lifecycle change to every subscriber, and the platform action's own HTTP response carries a complete snapshot the panel applies wholesale. The overlay's view chunk only exists from this moment — the manager compiles on start, which is why a stopped goof's overlay is blank rather than broken.",
        via: "broadcast + HTTP response",
        where: "goof/instance.ts · manager.snapshot",
        status: "verified",
      },
    ],
    takeaways: [
      "Compilation is a precondition of storage: a version row that exists is compilable, which moves 'it didn't build' off the stream and into generation.",
      "The compiled module is per bundle hash; the context is per instance. That split is what makes one definition run for many streamers.",
      "Nothing about a goof is trusted before this point and nothing is checked after it — the lint and shape gates are the last chance.",
    ],
  },

  {
    id: "overlay",
    title: "How OBS gets pixels",
    question: "The overlay is generated code. How does it reach the browser, and what is it allowed to do there?",
    blurb:
      "The host page knows an instance id and a bundle hash and nothing else. Everything goof-specific arrives as a module fetched at runtime — which is why pointing this URL at a different instance changes what renders with no redeploy.",
    steps: [
      {
        lane: "browser",
        title: "OBS loads /overlay/:instanceId/:token",
        detail:
          "The token is per instance, not per streamer and not per definition — so revoking one goof's Browser Source URL doesn't invalidate every other one, and two streamers running the same library goof never share a URL.",
        where: "goof_instances.overlayToken",
        status: "verified",
      },
      {
        lane: "web",
        title: "The server component checks the token against SQLite directly",
        detail:
          "The web process holds the same database file open as the runtime. A bad token 404s here, before any runtime call — and 404 rather than 403, because there is no reason to confirm the instance exists.",
        via: "HTTP GET, server render",
        where: "app/overlay/[instanceId]/[token]/page.tsx",
        code: "if (!instance || instance.overlayToken !== token) notFound();",
        status: "verified",
      },
      {
        lane: "web",
        title: "Snapshot fetched, theme resolved to CSS variables",
        detail:
          "Theme resolves at request time into custom properties on the host root, so restyling every goof a streamer owns is a value change on one column with no bundle rewritten. It reaches the view through the cascade rather than as a prop, which is what lets a theme change restyle without re-rendering anything.",
        via: "fetchSnapshot over the internal API",
        where: "overlay-primitives/tokens · themeToCssVars",
        status: "verified",
      },
      {
        lane: "browser",
        title: "The host mounts and imports the view chunk by hash",
        detail:
          "A fully dynamic import of a content-addressed URL. The hash in the path means the URL changes exactly when the code does, so a Browser Source's aggressive caching stops being a hazard and becomes an immutable-asset win.",
        via: "OverlayClient effect",
        where: "OverlayClient.tsx",
        code: "const chunk = await import(\n  /* webpackIgnore: true */ /* turbopackIgnore: true */\n  `/overlay/${instanceId}/${token}/view/${bundleHash}`\n);",
        status: "verified",
      },
      {
        lane: "web",
        title: "The chunk route re-checks the token and proxies",
        detail:
          "Proxied through Next rather than fetched cross-origin from the runtime: the gate stays in one place and a module import needs no CORS. The response carries a year-long immutable cache header, which is only safe because of the hash.",
        via: "GET /overlay/:id/:token/view/:hash",
        where: "app/overlay/[instanceId]/[token]/view/[hash]/route.ts",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The runtime serves the file out of the compiled cache",
        detail:
          "`viewChunkPath` reads the map of bundles compiled on this process, so an instance that is not running has no chunk to serve.",
        via: "GET /instances/:id/view/:hash with the internal token",
        where: "httpServer.ts · manager.viewChunkPath",
        code: "res.sendFile(path, { dotfiles: \"allow\" });",
        status: "verified",
        trap: "`sendFile` defaults to `dotfiles: \"ignore\"` and the cache lives in `.goof-cache` — so this route 404'd on every request and the overlay had never once rendered, while everything else looked healthy.",
      },
      {
        lane: "browser",
        title: "mount(container, { audio }) — synthesized, not authored",
        detail:
          "The loader wrote this wrapper; no goof author sees it. It creates the chunk's own React root and installs the audio bridge into the chunk's module scope. The chunk carries its own React copy, because a view rendered by a different React instance than the one its hooks call into breaks outright.",
        via: "the imported module's export",
        where: "goof/loader.ts VIEW_ENTRY_SOURCE · overlay-primitives/audio.ts",
        status: "verified",
      },
      {
        lane: "browser",
        title: "Socket opens, then a REST snapshot closes the gap",
        detail:
          "In that order, and the order is the point: OBS reloads its Browser Source whenever it feels like it, so an overlay can never rely on push-only sync. A snapshot older than a push that already landed is discarded by version.",
        via: "WebSocket open handler",
        where: "OverlayClient.tsx resync",
        status: "verified",
      },
      {
        lane: "browser",
        title: "State pushes drive render(), state stays in refs",
        detail:
          "The host deliberately does not hold the goof's state in React state: the chunk owns its own root, so pushing state through the host's render would be a second, pointless reconciliation per push inside the process encoding the stream.",
        via: "WebSocket frames",
        where: "OverlayClient.tsx draw()",
        status: "verified",
      },
    ],
    takeaways: [
      "The host is generic by construction — instance id plus bundle hash. Everything else is fetched.",
      "Content addressing is what makes an aggressive cache safe rather than dangerous.",
      "The view gets exactly two things: `{ state, controls }` and an audio bridge handed in at mount. No globals, no context across the boundary.",
    ],
  },

  {
    id: "chat",
    title: "A chat message reaching a goof",
    question: "Where does chat enter, and why can't a goof tell rehearsal from live?",
    blurb:
      "Dry mode is not a separate environment. It is the same live runtime with one object swapped underneath a router the goof is holding — which is why nothing generated ever branches on it.",
    steps: [
      {
        lane: "browser",
        title: "Rehearsal: a message enters simulated chat",
        detail:
          "Three ways, all landing on `simulated.inject`: the compose box (one message as a named viewer), the filler toggle (canned ambient lines on a timer), and a take — one of the goof's `logic.test.ts` cases replayed step by step against the live instance.",
        where: "TwitchChat.tsx · takePlayer.ts · PlatformAction injectChatMessage / setFiller / playTake",
        status: "partial",
      },
      {
        lane: "runtime",
        title: "SimulatedChatSource builds a ChatMessage",
        detail:
          "The same shape Twitch would produce, with a `sim-` prefixed user id and the identity of whatever it stands in for. No model, no self-driving cast anymore — just `inject` and a canned filler rotation.",
        via: "POST /instances/:id/platform → simulated.inject",
        where: "chatSource/simulated.ts",
        status: "verified",
      },
      {
        lane: "outside",
        title: "Live: Twitch EventSub produces the same shape",
        detail:
          "The only difference downstream is which object the router points at. Verified against a real Twitch app: OAuth completed, Twitch confirmed the subscription, and a message typed in the channel arrived stamped with the Twitch source. The write path (sendMessage) is still unexercised, since it posts into a live channel.",
        where: "chatSource/twitch.ts",
        status: "partial",
      },
      {
        lane: "runtime",
        title: "The router fans out to whoever subscribed",
        detail:
          "Every goof holds the *router*, never a concrete source. Switching mode re-subscribes the router to the new source and leaves every goof's handler registration untouched — so a streamer can flip to live mid-session without restarting anything.",
        via: "onMessage fan-out",
        where: "chatSource/router.ts",
        code: "setActive(source: ChatSource, mode: ChatMode): void {\n  this.unsubscribeActive?.();\n  this.active = source;\n  this.activeMode = mode;\n  this.unsubscribeActive = this.active.onMessage((msg) => this.fanOut(msg));\n}",
        status: "partial",
      },
      {
        lane: "runtime",
        title: "The pool registry sees the message first",
        detail:
          "A pool subscribes to chat when the goof creates it. A message equal to the trigger adds a viewer keyed by user id, so spamming the command is idempotent. Pools are restored from disk before the first message lands, which is what makes a mid-stream restart invisible to viewers.",
        via: "chat.onMessage inside PoolRegistry.create",
        where: "platform-primitives/src/pool.ts",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The goof's own handler is called through the context",
        detail:
          "Subscribing marks the `chat` capability as used, and the unsubscribe is kept so teardown can release it. A goof that never declared `chat` still receives the message — the declaration warns, it does not withhold.",
        via: "context.chat.onMessage wrapper",
        where: "platform-primitives/src/context.ts",
        status: "verified",
      },
      {
        lane: "goof",
        title: "The goof decides what the message means",
        detail:
          "Filtering, matching against its own state, speaking, publishing — all of it goof logic. The platform contributed the message shape and the subscription, and nothing else.",
        where: "goofs/<name>/logic.ts",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Pool changes persist with everything else",
        detail:
          "The pool rides the same coalesced snapshot write as state. Losing it mid-stream would mean asking every viewer to type the join command again, which nobody does twice — so it is durable rather than in-memory.",
        via: "onPoolChange → durable.update({ pool })",
        where: "goof_state_snapshots.pool",
        status: "verified",
      },
    ],
    takeaways: [
      "The router exists so that mode is a platform fact a goof cannot observe or branch on.",
      "Opt-in pools rather than the raw chatter list: being spoken aloud on stream is high-visibility enough that consent is the right default.",
      "Everything downstream of the router is exercised daily by the simulated source — the live source is the one unproven link.",
    ],
  },

  {
    id: "speech",
    title: "From speak() to sound and motion",
    question: "A goof asks for a line to be spoken. Who picks the voice, who stores the audio, and what moves the avatar?",
    blurb:
      "The longest path in the system, and the one where the goof does the least: it hands over text and a role name. Everything after that — vendor, channel policy, storage, playback, autoplay, and the analyser driving the animation — is the platform's.",
    steps: [
      {
        lane: "goof",
        title: "goof.tts.speak(text, { as, voice, await })",
        detail:
          "`as` names a speaker channel; `voice` names an alias for a role, never a vendor's voice id. A goof naming a vendor's id would bake that vendor's vocabulary into generated code forever. `await` is for a cast reading a script — off by default, because a goof voicing chat wants each line dispatched and dropped when the channels are full.",
        where: "goofs/<name>/logic.ts",
        code: "await goof.tts.speak(msg.text, { as: \"spotlight\", voice: \"spotlight\" });",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The director applies channel policy before anything is synthesized",
        detail:
          "Five channels, at most one line in flight per speaker, newest-first, backlog discarded. Throughput is far below chat volume, so most eligible messages will never be voiced and the only real question is which ones get dropped — and TTS arriving ninety seconds late is worse than none.",
        via: "context.tts.speak → SpeechDirector.speak",
        where: "platform-primitives/src/tts.ts",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "The alias resolves against instance config, at synthesis time",
        detail:
          "Read live rather than captured, so rebinding a voice in the panel takes effect on the next line without restarting mid-segment. An unbound alias resolves to undefined, which the provider reads as 'use your default' — a config gap must not silence a live stream.",
        via: "resolveVoice(alias)",
        where: "goof_instances.voiceBindings",
        status: "partial",
      },
      {
        lane: "outside",
        title: "The provider synthesizes and hands back bytes",
        detail:
          "Resolved once at boot; nothing above `packages/tts` learns which vendor it is. With no credentials configured this is the silent provider, so the entire path still executes.",
        via: "TtsProvider.synthesize({ text, voiceId })",
        where: "packages/tts/src/index.ts",
        status: "partial",
      },
      {
        lane: "store",
        title: "The platform stores the audio, not the provider",
        detail:
          "One implementation shared by every vendor: write the bytes under a random UUID and return a URL. Adding a provider never means reimplementing file handling.",
        via: "storeSpeechAudio",
        where: "data/tts/<uuid>.<ext>",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Delivery is pure fan-out — nothing is persisted",
        detail:
          "Speech is ephemeral: there is nothing to mirror into memory and nothing to write, so the callback is a one-liner. `speak()` resolves here, on *dispatch* — awaiting playback for every caller would block the goof's handler for the length of each line and serialise everything, so the drop policy could never engage. A caller that passed `await: true` waits for the last step below instead.",
        via: "onSpeech → broadcast",
        where: "goof/instance.ts",
        status: "verified",
      },
      {
        lane: "browser",
        title: "The overlay plays it on that speaker's channel",
        detail:
          "One analyser per speaker rather than one globally, because several voices may be audible at once and each bound component has to move to its own voice rather than a summed amplitude. A newer line for the same speaker stops the older one, mirroring the runtime's drop policy.",
        via: "WebSocket speech event → OverlayAudio.play",
        where: "overlayAudio.ts",
        status: "verified",
      },
      {
        lane: "browser",
        title: "The audio element fetches from the runtime, cross-origin",
        detail:
          "This is the one path that bypasses the internal token — an `<audio>` element cannot send a header. The filenames are random UUIDs and nothing sensitive is there.",
        via: "GET /tts/:file · Access-Control-Allow-Origin: *",
        where: "httpServer.ts",
        status: "verified",
        trap: "Without that CORS header the AnalyserNode reads the tainted stream as pure silence: audible speech, a motionless avatar, and no error anywhere.",
      },
      {
        lane: "browser",
        title: "The bound component animates from the analyser",
        detail:
          "The view subscribes by speaker name and receives an amplitude per animation frame, decay-smoothed by a motion token so how speech looks is themeable rather than baked in. The goof never sets a speaking flag and never sees a URL.",
        via: "subscribeToSpeaker(speaker)",
        where: "overlay-primitives/components.tsx · SpeakingAvatar",
        status: "verified",
        trap: "This was the last thing here to become true. The graph was confirmed correct in a real browser long before the avatar ever moved — audio fetched, element playing, context running, analyser read hundreds of times — while every sample came back as digital silence, because the placeholder provider zeroed its own sample data. Nothing anywhere reported a fault. It is asserted frame by frame now, against checked-in real speech.",
      },
      {
        lane: "browser",
        title: "The page reports the ending back up the socket",
        detail:
          "The one thing that travels browser to runtime. Only the page knows when a line stopped, so before this the runtime approximated playback from character count and a goof sequencing a cast could only sleep and hope. It fires for every kind of ending — played out, superseded, refused by autoplay, failed to load — because a caller waiting on `await: true` has to be released by all of them. The channel budget still frees on the estimate rather than on this: a channel held on a signal that may never arrive would go permanently quiet.",
        via: "OverlayEvent speechEnded → SpeechDirector.speechEnded",
        where: "OverlayClient.tsx · wsServer.ts",
        status: "verified",
      },
    ],
    takeaways: [
      "A goof hands over text and a role. It never touches a URL, a vendor, a channel, or a playback state — and when it needs the next line to start as this one ends, it asks to be told rather than timing it.",
      "Aliases are what make switching speech vendors a rebind of one column instead of a break in every goof that ever asked for a voice.",
      "This is the least-proven trace in the system: everything runs, nothing has been heard.",
    ],
  },

  {
    id: "persist",
    title: "What survives a restart",
    question: "The runtime restarts mid-stream. What comes back, what doesn't, and who decided?",
    blurb:
      "Two tables, one writer, and one rule about which fields wait. The failure this design exists to prevent is a streamer losing a half-marked board because we deployed.",
    steps: [
      {
        lane: "runtime",
        title: "Everything durable goes through one patch shape",
        detail:
          "Callers say *what changed*. Where it lands and how urgently is declared in a table, not decided again at each call site. Adding a primitive that owns durable state means adding a key and a row — an unknown key throws rather than being silently dropped.",
        where: "goof/persistence.ts · DurablePatch",
        code: "const FIELDS: Record<keyof DurablePatch, FieldSpec> = {\n  version: { target: \"snapshot\" },\n  data: { target: \"snapshot\" },\n  controls: { target: \"snapshot\" },\n  pool: { target: \"snapshot\" },\n  controlValues: { target: \"instance\", immediate: true },\n  voiceBindings: { target: \"instance\", immediate: true },\n  running: { target: \"instance\", immediate: true },\n};",
        status: "verified",
      },
      {
        lane: "store",
        title: "The rule: coalesce what the goof drives, write through what a human drives",
        detail:
          "Snapshot fields change at goof frequency, so a chatty goof must not become a disk write per chat message. Instance-row fields change at human frequency and are read by the *web app in a different process*, so coalescing them buys nothing and opens a window where another process reads a stale value.",
        where: "goof_state_snapshots vs goof_instances",
        status: "verified",
      },
      {
        lane: "store",
        title: "Two processes, one SQLite file, WAL enabled",
        detail:
          "The runtime writes; the web app reads instance rows directly during server render and gets everything else through the internal API. That is the real reason the instance-row fields are not allowed to sit in a buffer.",
        where: "packages/db/src/client.ts",
        code: "sqlite.pragma(\"journal_mode = WAL\");",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Shutdown suspends; it does not stop",
        detail:
          "Teardown happens in memory and the `running` flag is left alone, so a deploy or reboot resumes exactly what was live. Getting these backwards means a deploy looks like the streamer stopping every goof, and the process comes back up with nothing running.",
        where: "goof/instance.ts suspend() vs stop()",
        code: "async shutdown(): Promise<void> {\n  for (const runtime of this.runtimes.values()) {\n    await runtime.suspend();   // NOT stop()\n  }\n}",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Boot resumes whatever the column says",
        detail:
          "Not what was in memory, not what a process manager thinks — the persisted flag. One goof that fails to resume is logged and skipped, because a single broken bundle must not keep the others down.",
        where: "goof/manager.ts bootRunning",
        code: "const rows = db.select({ id: goofInstances.id })\n  .from(goofInstances)\n  .where(eq(goofInstances.running, true)).all();",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Rehydration happens in the instance constructor",
        detail:
          "State, published controls and viewer pools all come back from the snapshot row; control values and voice bindings come off the instance row. A restarted goof re-registers its handlers from scratch, but sees the world exactly as it left it.",
        where: "goof/instance.ts constructor",
        status: "verified",
      },
      {
        lane: "runtime",
        title: "Reset is the only way back to the beginning",
        detail:
          "Platform-level, so no generated code has to remember to provide it and every goof gets it for free. It clears the snapshot and clones the declared initial state — and deliberately leaves control values and voice bindings alone, because instance config is not state.",
        where: "goof/instance.ts resetState",
        code: "this.durable.clearSnapshot();\nthis.data = structuredClone(this.deps.compiled.initialState);",
        status: "verified",
      },
    ],
    takeaways: [
      "Lifecycle is a row, not a process fact. Everything about restart behaviour follows from that one decision.",
      "The split between coalesced and immediate writes is not an optimisation detail — it is a cross-process correctness rule.",
      "Verified against a genuinely killed process, not a mocked one: board still marked, only the running goofs resumed.",
    ],
  },
];

export function traceById(id: string): Trace | undefined {
  return TRACES.find((trace) => trace.id === id);
}
