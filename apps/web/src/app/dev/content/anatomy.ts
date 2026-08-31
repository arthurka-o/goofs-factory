/**
 * Anatomy: the two shapes everything else in the plumbing is built around — what a *bundle*
 * is, and what the database holds. Read the traces for motion; read this for the nouns.
 */

export interface BundleFile {
  path: string;
  required: boolean;
  exports: string;
  role: string;
  /** Why this file is separate, when that isn't obvious. */
  why?: string;
}

export const BUNDLE_FILES: BundleFile[] = [
  {
    path: "state.ts",
    required: true,
    exports: "initialState",
    role: "The goof's own state shape and its starting value.",
    why: "The platform clones this per instance and never reads inside it. Its type is the goof's; from the platform's side it is `unknown` and stays `unknown`.",
  },
  {
    path: "controls.ts",
    required: true,
    exports: "controls",
    role: "The initial control declaration, stored on the version as the controls manifest.",
    why: "Stored so the panel can render a goof's controls before it has ever started. The goof may re-declare at any moment and the panel follows.",
  },
  {
    path: "capabilities.ts",
    required: true,
    exports: "capabilities",
    role: "What the bundle declares it will reach for: chat, pool, tts, llm.",
    why: "Required rather than optional, because 'declared nothing' and 'said nothing' must not be indistinguishable. Only capabilities with external reach or metered cost are declarable — state, controls and log are universal and free.",
  },
  {
    path: "logic.ts",
    required: true,
    exports: "default start(goof)",
    role: "Called once per instance with that instance's context. May return a cleanup function.",
    why: "The only entry point. Everything the goof may do arrives as the argument, so there is nothing to import and no registry to reach into.",
  },
  {
    path: "view.tsx",
    required: false,
    exports: "default View({ state, controls })",
    role: "The overlay view, composed from the graphics library.",
    why: "Optional — a goof with no overlay presence is legitimate, and the host renders nothing for it.",
  },
];

export interface SynthesizedFile {
  name: string;
  role: string;
  detail: string;
}

export const SYNTHESIZED: SynthesizedFile[] = [
  {
    name: "__entry.ts",
    role: "Re-exports all four backend exports from one module.",
    detail:
      "So the platform gets `start`, `initialState`, `controls` and `capabilities` from a single import while the authored bundle keeps exactly the shape the contract describes. No goof author writes or sees this.",
  },
  {
    name: "__view-entry.jsx",
    role: "Wraps view.tsx in mount(container, { audio }).",
    detail:
      "Creates the chunk's own React root and installs the audio bridge into the chunk's module scope. The chunk bundles its own React copy — a view rendered by a different React instance than the one its hooks call into breaks outright, and the speaking avatar uses hooks.",
  },
];

export interface StoreTable {
  name: string;
  holds: string;
  mutability: string;
  writtenBy: string;
  readBy: string;
  columns: { name: string; note: string }[];
}

export const TABLES: StoreTable[] = [
  {
    name: "goof_definitions",
    holds: "Identity and metadata for one goof. No code, no streamer data.",
    mutability: "Rarely changes.",
    writtenBy: "Seeding today; generation later.",
    readBy: "Manager (for the name), panel snapshot, dashboard.",
    columns: [
      { name: "kind", note: "static or llm-enabled — whether an LLM is in the live path." },
      { name: "origin / visibility", note: "generated vs library, private vs shared. The library tier hangs off these." },
    ],
  },
  {
    name: "goof_definition_versions",
    holds: "The code, as one JSON blob of files, plus what compiling it revealed.",
    mutability: "Never mutated. Regeneration writes version N+1.",
    writtenBy: "Seed / generation, only after a successful compile.",
    readBy: "Manager on load.",
    columns: [
      { name: "files", note: "path -> contents. One column, because a bundle is always read and written as a whole unit." },
      { name: "bundleHash", note: "sha256 of the canonical serialization. Dedup key, version identity, and the overlay's chunk URL." },
      { name: "controlsManifest / capabilities", note: "Derived from the files by whichever platform version compiled first — a cache, not user data, and re-derived when it disagrees with a fresh compile." },
      { name: "sdkVersion", note: "Flags an instance as needing regeneration on load rather than failing mid-stream." },
    ],
  },
  {
    name: "goof_instances",
    holds: "One streamer's installation: their config, their URL, their lifecycle.",
    mutability: "Human-frequency writes, all written through immediately.",
    writtenBy: "InstancePersistence (runtime process).",
    readBy: "Both processes — the web app reads this row directly during server render.",
    columns: [
      { name: "pinnedVersion", note: "Improving a shared goof must never change it under someone's live stream." },
      { name: "running", note: "Lifecycle as a persisted property, not a fact about process uptime." },
      { name: "controlValues", note: "Persisted values of valued controls — and therefore the per-instance config mechanism, with no separate settings system." },
      { name: "voiceBindings", note: "Voice alias -> the configured provider's voice id. Instance-level, so one definition runs with different voices per streamer." },
      { name: "overlayToken", note: "Per instance, so revoking one goof's URL doesn't invalidate every other one." },
      { name: "themeOverrides", note: "Resolved to CSS custom properties at request time; restyles every goof with no bundle rewritten." },
    ],
  },
  {
    name: "goof_state_snapshots",
    holds: "The durable half of a running goof: its opaque state, its published controls, its pools.",
    mutability: "Goof-frequency writes, coalesced to at most one per instance per 250ms plus a flush on shutdown.",
    writtenBy: "InstancePersistence.",
    readBy: "The instance constructor, on every load.",
    columns: [
      { name: "data", note: "The platform's entire view of a goof's state: stored, versioned, broadcast, never parsed." },
      { name: "version", note: "Monotonic, so a client can discard an out-of-order push." },
      { name: "controls", note: "The current declaration, which may differ from the version's manifest the moment a goof re-declares." },
      { name: "pool", note: "Opt-in viewers by command. Durable because asking everyone to re-join mid-stream is a visible failure." },
    ],
  },
  {
    name: "goof_usage_events",
    holds: "One row per metered external call — every TTS and LLM call a goof caused.",
    mutability: "Append-only, written straight through rather than coalesced: a metered call is already rate-limited by the channel budget, and a billing row lost to a crash costs more than the write it saved.",
    writtenBy: "GoofInstanceRuntime, via the context's onMetered hook.",
    readBy: "The panel snapshot, rolled up per instance.",
    columns: [
      { name: "streamerId / goofInstanceId / goofDefinitionId / runId", note: "Plain columns, not references. Every other table cascades from the streamer or the instance, which is right for state and wrong for a financial record — deleting a goof must not erase what it already spent. runId names the generation a creation-time call belongs to; null for a running goof's calls." },
      { name: "provider", note: "The vendor that actually served the call. Never optional: rates differ per vendor, and switching TTS vendor here is a config rebind by design." },
      { name: "model", note: "The provider-side SKU the rate hangs off — an LLM model id, or the concrete voice id for speech, since premium voices are not priced like ordinary ones." },
      { name: "characters / inputTokens / outputTokens", note: "The billed units, kept apart rather than collapsed into one total: an LLM prices input and output differently, so a single number could not be priced back out." },
    ],
  },
  {
    name: "generation_runs",
    holds: "One generation, from the description to whatever became of it — the parent of generation_events. A generation is two runs: the draft phase and the build phase are separate calls with the review pause between them living in the browser.",
    mutability: "outcome and finishedAt are set once, when the run ends. After GENERATION_RETENTION_DAYS the runtime redacts the streamer's words in place (redactedAt marks it); the counts stay. Grows without bound otherwise.",
    writtenBy: "GenerationJobs, via the injected generation log. Redacted / deleted by the runtime's pruneGenerationHistory and the /dev/requests delete route.",
    readBy: "The request-log reader at /dev/requests — refusal rate, parked capabilities, draft-vs-approved diff.",
    columns: [
      { name: "streamerId", note: "Denormalized, no reference — like goof_usage_events, a run's record must outlive the goof, and a run that never converged has no goof at all." },
      { name: "outcome", note: "built | drafted | refused | failed-*. Open vocabulary — a new terminal state is a new string, not a migration." },
      { name: "definitionId", note: "Set iff a bundle compiled and was stored. `on delete set null`, so removing the goof keeps the run's history." },
      { name: "redactedAt", note: "When the streamer's words were stripped from this run and its events, past the retention window. Null means the text is still here. The envelope — verdict, outcome, tokens — survives redaction so refusal rate stays a question about all of history." },
    ],
  },
  {
    name: "generation_events",
    holds: "One step of a generation — a triage verdict, a drafted scenario set, the streamer's approval, a repair round, the compile. Replaced goof_generation_attempts, which held only rounds.",
    mutability: "Append-only, ordered by seq within a run.",
    writtenBy: "GenerationJobs, via the injected generation log; a model call also writes the paired goof_usage_events row.",
    readBy: "generate-web's per-round artifacts; the request-log reader at /dev/requests (a run's full event stream, the round bundles behind it).",
    columns: [
      { name: "kind", note: "A bare string, not an enum. The step vocabulary lives in @goofs/types (GenerationEventKind), so adding, removing or reordering a pipeline step needs no migration. The kind-to-streamer-label mapping is a web concern and never enters a shared package." },
      { name: "payload", note: "Kind-specific JSON — the triage verdict, the drafted sentences, the round's problems. Shape documented in @goofs/types, not enforced by the DB." },
      { name: "files", note: "The bundle a round or compile produced. Deliberately not in the definition tables, so code that failed validation can never be loaded by any path that reads a goof." },
    ],
  },
];

export interface Boundary {
  title: string;
  rule: string;
  why: string;
  breaks: string;
}

export const BOUNDARIES: Boundary[] = [
  {
    title: "Nothing goof-specific in a shared package",
    rule: "A goof owns its state shape, its logic, its view and its declared controls. The platform owns everything else.",
    why: "If adding a second goof means editing our source, the boundary has already broken — and with one goof, 'correctly generic' and 'hardcoded to this goof' are observationally identical.",
    breaks: "A platform type naming a concept from one goof; a control union the platform enumerates; a panel with one goof's buttons in its JSX.",
  },
  {
    title: "Capabilities are passed in, never imported",
    rule: "A goof's entry point receives one context object carrying everything it may do.",
    why: "A module-level registry cannot survive an isolate boundary, quietly caps the product at one goof per streamer, and makes it impossible to run one definition as many instances.",
    breaks: "Any shared mutable module state a goof reaches into by id. The first build had exactly this, keyed by streamer.",
  },
  {
    title: "Goof state is opaque",
    rule: "The platform stores `{ version, updatedAt, data }` and never reads inside `data`.",
    why: "It is the same rule as the open control wire format: the moment the platform understands a goof's fields, it can only run goofs whose fields it understands.",
    breaks: "Any platform code branching on a state field, or a merge strategy that inspects shape.",
  },
  {
    title: "Audio is the platform's, end to end",
    rule: "A goof asks for text to be spoken as a named speaker. Delivery, playback, autoplay policy, channel concurrency and the animation are ours.",
    why: "This is what makes consistent TTS presentation a property of the system rather than something each generated goof is trusted to get right.",
    breaks: "A goof handling an audio URL, setting a speaking flag, or naming a vendor's voice id instead of an alias.",
  },
  {
    title: "No vendor vocabulary outside its package",
    rule: "Speech and inference sit behind provider interfaces; no vendor's name appears outside packages/tts and packages/llm.",
    why: "That spend is metered and marked up, so shopping cost and quality per vendor is a business capability — and a vendor's vocabulary leaking into the goof contract would make it unswappable exactly when leaving becomes attractive.",
    breaks: "A vendor name in a type, an env var outside the provider package, a voice id in a bundle.",
  },
  {
    title: "The security boundary is the API surface, not the URL",
    rule: "Generated code can only call our primitives; it never gets raw network egress. Chat-derived text is escaped structurally.",
    why: "Gating overlay and panel URLs is hygiene — it stops someone stealing a streamer's private page. It is not what stops multi-tenant generated code from misbehaving.",
    breaks: "Treating the overlay token as the isolation story. The sandbox is still out of MVP scope, which the capability contract makes a swap rather than a rewrite.",
  },
];
