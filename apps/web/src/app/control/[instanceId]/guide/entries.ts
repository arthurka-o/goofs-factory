/**
 * The guide layer's content.
 *
 * Every entry annotates one thing in the control panel: what a streamer gets from it, what
 * the platform is actually doing underneath, and — the part that matters while the product is
 * half-built — whether that path has genuinely run or only compiled.
 *
 * This is data, deliberately. The panel is generic by contract, so the guide must not require
 * touching component code to explain a new surface, and nothing in here may name a *goof*:
 * annotations describe the platform, not spotlight or bingo.
 */

/**
 * `verified` is reserved for paths that have actually executed and been observed. `written`
 * means it typechecks and has never run against the real thing, which is a different and much
 * weaker claim — conflating the two is how the first build passed every milestone while being
 * wrong.
 */
export type GuideStatus = "verified" | "partial" | "written" | "absent" | "redesign";

export interface GuideEntry {
  title: string;
  status: GuideStatus;
  /** Product-side: what the streamer gets. Written from their side of the screen. */
  what: string;
  /** Platform-side: the mechanism, and the reasoning that isn't obvious from the code. */
  how: string;
  /** Where to look. Line numbers are omitted on purpose — they rot. */
  where?: string;
  code?: string;
}

export const STATUS_LABEL: Record<GuideStatus, string> = {
  verified: "Runs today",
  partial: "Partly built",
  written: "Never run for real",
  absent: "Not built",
  redesign: "Redesigned surface",
};

export const GUIDE: Record<string, GuideEntry> = {
  tally: {
    title: "Status bar",
    status: "redesign",
    what:
      "Whether the goof is on your stream, and whether this panel is Live or in Test. Those are the two things to check before touching anything else.",
    how:
      "They are independent facts and the old panel conflated them — a badge for one, the dry/live switch buried in a tab for the other. Both are in the status bar now, and the Live/Test switch is the switch itself, not a badge reporting it from a tab away. Running is persisted rather than derived from process uptime, so a deploy mid-stream resumes instead of silently stopping everything.",
    where: "goof_instances.running · goof_instances.panelMode",
    code: "// Lifecycle is a persisted property, not a fact about uptime.\nconst rows = db.select({ id: goofInstances.id })\n  .from(goofInstances)\n  .where(eq(goofInstances.running, true)).all();",
  },

  preview: {
    title: "Overlay preview",
    status: "redesign",
    what:
      "The real overlay, in an iframe, exactly as OBS renders it. In Live it is a small muted glance in the rail, and Expand grows it in place — the rail widens, the deck stays operable beside it. In Test it is the left half of the stage, always at size and with sound on, the way you watch your own stream. Window pops it out to park next to OBS either way. The corner chip toggles its audio.",
    how:
      "The old panel had no preview at all, so every action meant alt-tabbing into OBS; the redesign after that made it the centrepiece, which crowded out the controls. Live keeps it a rail glance; Test is a monitoring posture, so there it is the stage. The frame is laid out at OBS's 1920×1080 canvas and scaled down — the overlay tokens are absolute pixels sized for 1080p, so a smaller canvas would compose differently from the broadcast. This is the same token-gated route OBS loads (plus `?preview=1`), not a reimplementation — if it looks right here it is right there. The frame is inert (`pointer-events: none`) so a stray click can't wake its audio and double TTS onto the stream; `?preview=1` swaps click-anywhere-to-unblock for a mute toggle the panel drives over postMessage. In Test the panel asks the overlay to unmute on load — best effort, since a browser can still refuse audio without a gesture in that frame, and the chip reports the real state. Muting takes the master gain to zero with the context still running, so a line that played while muted is finished rather than frozen and waiting to replay. It stays blank while the goof is stopped because the runtime only compiles a bundle on start — the view chunk genuinely does not exist to serve yet.",
    where: "app/overlay/[instanceId]/[token]/",
    code: "// The chunk 404s unless the instance is running — the manager\n// compiles on start and viewChunkPath reads that map.\nviewChunkPath(bundleHash: string): string | null {\n  return this.compiled.get(bundleHash)?.viewChunkPath ?? null;\n}",
  },

  deck: {
    title: "Action deck",
    status: "redesign",
    what:
      "The goof's own actions as large targets with number keys. Press 1–9 without looking away from your game.",
    how:
      "Streamers operate this while playing, often through a Stream Deck. Small inline form buttons are the wrong shape for that. Hotkeys are assigned in declaration order and skip the board, which is directly manipulable and would need twenty-five of them. What has not changed is the part that matters: this still renders whatever the goof declared and still knows only the seven control kinds.",
    where: "ActionDeck.tsx",
    code: "// Presentation changed. The contract underneath did not:\n// the renderer knows kinds, and has never heard of a goof.\nswitch (control.kind) {\n  case \"button\": case \"image\": case \"grid\":\n  case \"toggle\": case \"select\": case \"number\": case \"text\":\n}",
  },

  controls: {
    title: "Controls come from the goof",
    status: "verified",
    what:
      "These buttons are published by the goof itself, which is why they are completely different for each one.",
    how:
      "This renderer knows the seven control kinds and nothing else. The first build's panel was JSX with one goof's buttons hardcoded into it — the same mistake as a closed action union, one layer up. A goof may re-declare its controls at any moment and the panel re-renders to whatever the current list is, because a fixed list could express neither 'one control per cell' nor 'the labels changed'.",
    where: "ActionDeck.tsx · platform-primitives/src/controls.ts",
    code: "declare(list: ControlDescriptor[]): void {\n  this.descriptors = list;\n  // ...seed defaults for newly declared valued controls\n  this.deps.onDeclare(list);\n}",
  },

  board: {
    title: "A board is one control",
    status: "verified",
    what: "Twenty-five squares, but a single published control. Press one and it marks.",
    how:
      "This is the sharpest test in the system. A press dispatches `<gridId>:<cellId>` — an id matching no declared descriptor. The dispatch path deliberately does not require an id to have been declared; the goof takes delivery of the whole family with one prefix handler. Parameterized controls are the most likely place a 'generic' control system turns out not to be, so if you ever find yourself adding a lookup that rejects undeclared ids, that is the closed-union mistake coming back.",
    where: "platform-primitives/src/controls.ts",
    code: "const descriptor = this.descriptors.find(d => d.id === controlId);\n// undefined for \"board:7\" — intended\n\nfor (const [prefix, handlers] of this.prefixes) {\n  if (!controlId.startsWith(prefix)) continue;\n  for (const h of handlers) { h(controlId, value); handled = true; }\n}",
  },

  dispatch: {
    title: "What a press actually does",
    status: "verified",
    what: "Presses reach the goof through the runtime, and a press that nothing is listening for tells you so.",
    how:
      "The browser never talks to the runtime directly for anything privileged — the internal token is attached server-side in the API route, which keeps the gate in one place. Dispatch returns whether anything was listening, so a press on a control the goof has since stopped handling surfaces as a no-op instead of vanishing silently.",
    where: "app/api/instances/[id]/control/route.ts · httpServer.ts",
    code: "const handled = runtime.dispatchControl(body.controlId, body.value ?? null);\nres.json({ ok: true, handled });",
  },

  fields: {
    title: "Settings the goof declared",
    status: "verified",
    what: "Values this goof wants you to set. They stick around and come back next time it starts.",
    how:
      "Valued controls persist on the instance row, and that is also the per-instance config mechanism — it is how two streamers run the same library goof with different board sizes or viewer caps with no separate settings system. They commit on blur or Enter rather than per keystroke, because every dispatch is a round trip that persists a value and can wake a goof handler.",
    where: "goof_instances.controlValues",
    code: "controlValues: text(\"control_values\", { mode: \"json\" })\n  .$type<Record<string, ControlValue>>()\n  .notNull().default({}),",
  },

  startstop: {
    title: "Start and stop",
    status: "verified",
    what: "Runs or halts the goof. Stopping keeps its state — a marked board stays marked.",
    how:
      "Stopping persists `running = false`, so boot will not resume it. Process shutdown does something different on purpose: it suspends, tearing down in memory while leaving the flag alone. Getting those two backwards means a deploy looks like the streamer stopping every goof, and the runtime comes back up with nothing running.",
    where: "runtime/src/goof/instance.ts · manager.ts",
    code: "async shutdown(): Promise<void> {\n  for (const runtime of this.runtimes.values()) {\n    await runtime.suspend();   // NOT stop()\n  }\n}",
  },

  reset: {
    title: "Reset goof state",
    status: "verified",
    what: "Throws away everything this goof has accumulated and puts it back to its starting state. Your settings are kept.",
    how:
      "Platform-level, so no generated code has to remember to provide it and every goof gets it for free. Since nothing about a goof's state auto-clears, this is the only way back. It clones the declared initial state rather than assigning it — that constant is shared by every instance of the definition, so the moment generated code mutates it in place, two streamers would be writing into one object.",
    where: "runtime/src/goof/instance.ts",
    code: "this.durable.clearSnapshot();\nthis.data = structuredClone(this.deps.compiled.initialState);",
  },

  chatmode: {
    title: "Live and Test",
    status: "partial",
    what:
      "Live is the working panel. Test reveals the rehearsal deck and a second switch: read a fabricated audience, or watch your real channel — without leaving the test surface. Per goof, so one can be on air while you build another.",
    how:
      "Both chat sources run for the whole process; each goof's own router is wired to one of them by its persisted `chatMode`, and switching re-wires it mid-run without a restart — the goof never notices. Every goof on one source hears an identical stream, mode by mode, exactly as one Twitch channel feeds everyone. A goof in Test on simulated chat and a goof in Live are fully isolated: takes, filler and injection reach only the simulated side. The simulated path is verified end to end; the real-platform connection has never once run against a live app, so treat Live chat as unproven.",
    where: "runtime/src/goof/manager.ts · chatSource/router.ts",
    code: "// One router per instance, wired by its persisted chatMode.\nconst router = new ChatSourceRouter(this.sourceFor(chatMode), chatMode);\n// setInstanceChatMode: swap the source under a running goof.\nthis.routers.get(instanceId)?.setActive(this.sourceFor(next), next);",
  },

  inject: {
    title: "Send a fake message",
    status: "verified",
    what: "Chat as anyone you like. Join commands work, so you can nudge a goof into a state by hand.",
    how:
      "The compose box lands on `injectChatMessage`, which reaches every goof on simulated chat — one rehearsal channel, mirroring one Twitch channel. A join command fills the pool, a selection publishes state, a message from the selected viewer dispatches speech, the push lands over the socket, and the REST snapshot agrees with it: verified end to end. Filler is the same path with canned lines on a timer; a take is the same path with a script.",
    where: "runtime/src/chatSource/simulated.ts",
    code: "case \"injectChatMessage\":\n  deps.simulated.inject(action.userLogin, action.text);\n  break;",
  },

  take: {
    title: "Takes",
    status: "written",
    what:
      "This goof's own test cases, played against the live instance so you watch each one land on the overlay. Auto paces itself; Step waits for a click. Each starts by resetting the goof. The list leads with the situations worth watching — cases with two or more `test.beat` pause points — and folds the lean edge-case checks (empty, repeat, restart) into a disclosure. A `demonstrates` tag shows which approved sentence a case is the demo of.",
    how:
      "A take is a `logic.test.ts` case — the same code that runs in CI, the same designed inputs. `TakePlayer` resets the instance and runs `case.run()` with a `GoofTest` whose `say()`/`press()`/`advance()` drive the running goof (`simulated.inject`, `dispatchControl`, an overridable clock) instead of an in-memory fake, pausing between steps and streaming each assertion's result here. A case written with `test.beat(\"…\")` markers (a no-op in CI) paces beat to beat, so a loop of joins is one pause not twenty; a case without them paces every action, collapsing identical consecutive ones. If a take passes in rehearsal it passes in CI. The old self-driving cast, the burst and the LLM chatter are gone — see `docs/Rehearsal.md`. Built, not yet exercised against a real generated goof.",
    where: "runtime/src/goof/takePlayer.ts · packages/goof-sdk/src/testing.ts",
    code: "// The case is written against initialState, so a faithful replay starts there.\nawait runtime.resetState();\nruntime.beginTake();\nawait testCase.run(new LiveGoofTest(runtime, simulated, pace, reportAssert));",
  },

  pool: {
    title: "Viewer pool",
    status: "verified",
    what: "Everyone who opted in by typing the join command. It survives restarts.",
    how:
      "Persisted deliberately: losing this mid-stream would mean asking every viewer to type the command again, which nobody does twice. It comes back alongside state and controls on restart — verified against a genuinely killed process, not a mocked one.",
    where: "goof_state_snapshots.pool",
    code: "pool: text(\"pool\", { mode: \"json\" })\n  .$type<Record<string, Viewer[]>>()\n  .notNull().default({}),",
  },

  voices: {
    title: "Voices",
    status: "partial",
    what:
      "Goofs ask for a voice by role — a narrator, a villain. You decide which real voice each role gets.",
    how:
      "A goof naming a vendor's voice id would bake that vendor's vocabulary into generated code forever. Instead it names an alias and you bind it here, so switching speech providers rebinds one column instead of invalidating every goof that ever asked for a voice. An unbound alias falls back to the provider's default rather than failing — a config gap must not silence a live stream. The roles offered are observed from calls the goof actually made, not guessed. Binding works; no real voice has ever spoken.",
    where: "goof_instances.voiceBindings · platform-primitives/src/context.ts",
    code: "// Read live rather than captured, so rebinding takes effect on\n// the next line spoken without restarting mid-segment.\nconst resolveVoice = (alias) =>\n  alias === undefined ? undefined : deps.voiceBindings()[alias];",
  },

  obs: {
    title: "OBS Browser Source",
    status: "verified",
    what: "Paste this into OBS and the goof appears on your stream.",
    how:
      "The token is per instance — not per streamer and not per definition. Revoking one goof's URL therefore does not invalidate every other one you have configured, and two streamers running the same library goof never share a URL. A wrong token 404s both the page and the view chunk.",
    where: "goof_instances.overlayToken",
    code: "overlayToken: text(\"overlay_token\").notNull(),",
  },

  speech: {
    title: "Speech and the talking avatar",
    status: "verified",
    what: "The platform speaks a goof's lines and animates whatever component is bound to that speaker.",
    how:
      "The goof never sees an audio URL and never sets a speaking flag — it asks for text to be spoken as a named speaker and everything after that is the platform's. The whole path now runs for real: speech synthesized against a live vendor account, and the avatar's motion asserted frame by frame in a browser by an automated harness. Two speakers voiced at once animate independently, and — the assertion that actually proves it — voicing one alone leaves the other perfectly still, which a single global amplitude fanned out to every avatar could not do. The overlay now reports a line's ending back to the runtime, which is what lets a goof voicing a cast start the next line exactly as the last one finishes instead of guessing at a duration. The channel budget still releases on an estimate from text length, deliberately: a channel held open waiting for a signal that never comes — no Browser Source running — would go quiet for good.",
    where: "packages/platform-primitives/src/tts.ts · overlay-primitives/src/components.tsx",
    code: "// Resolves when speech is dispatched to a channel — unless the\n// goof asked to be told when it *ends*. A fixed number of\n// channels, dropping rather than queueing without bound.",
  },

  spend: {
    title: "What this goof has spent",
    status: "verified",
    what: "Every speech and LLM call this instance made, counted in the units vendors bill on. A compact tally sits in the status bar; the breakdown, with vendors, is in the Setup drawer.",
    how:
      "One row per metered call, attributed to this instance and carrying the vendor that served it — because rates differ per vendor, and switching TTS vendor here is a config rebind by design, so a count that only knew 'characters' would misprice the moment it happened. It rides the snapshot rather than a push, so the status-bar tally refreshes on the resync after every press. Shown as raw quantities rather than money: the token conversion rates are genuinely undecided, and a placeholder currency figure would be believed. Usage rows keep no foreign keys, so deleting a goof cannot erase what it already spent. Not yet counted: the LLM spend of dry-mode's generated chatter, which belongs to the rehearsal harness rather than to any one goof and has nowhere to be attributed.",
    where: "apps/runtime/src/goof/usage.ts · packages/db/src/schema.ts",
    code: "// Written straight through, not coalesced like state: a metered\n// call is already rate-limited by the channel budget, and a\n// billing row lost to a crash costs more than the write it saved.",
  },

  events: {
    title: "Runtime events",
    status: "verified",
    what: "Everything the runtime is pushing to this page, live.",
    how:
      "State pushes are throttled to roughly frame rate on a leading edge, so the first push after a press is instant and the rest collapse. An OBS Browser Source re-renders on the same machine encoding the video, so a goof publishing per chat message would surface as the streamer's dropped frames — and they would blame their encoder. Generated code will never think about this, so it cannot be the goof's job.",
    where: "runtime/src/goof/instance.ts",
    code: "private queueStateBroadcast(): void {\n  if (this.broadcastTimer) { this.queuedState = true; return; }\n  this.broadcastState();          // leading edge\n  this.broadcastTimer = setTimeout(/* ... */, 33);\n}",
  },

  log: {
    title: "Log",
    status: "verified",
    what: "Anything the goof reports, plus warnings about it.",
    how:
      "Capability warnings land here. A goof declares what it reaches for, and using something undeclared warns once per instance without withholding it — once, because a goof calling an undeclared chat handler on every message would turn this panel into a denial of service against itself. Warn-only is deliberate for now: the point of this pass was landing the declaration, which is the expensive thing to change once bundles are generated and stored. A goof whose own handler fails lands here too, as an error naming which control or handler it was — contained rather than swallowed, because an error escaping a handler used to be able to take the whole runtime down.",
    where: "platform-primitives/src/context.ts",
    code: "const useCapability = (name) => {\n  if (declared.has(name) || warned.has(name)) return;\n  warned.add(name);\n  deps.onLog(\"warn\", `Used capability \"${name}\" without declaring it`);\n};",
  },

  state: {
    title: "Goof state",
    status: "verified",
    what: "Everything this goof is keeping track of, exactly as stored.",
    how:
      "The platform stores this blob and never parses it — it has no idea what any field means, and that is the point. Publishing does a shallow top-level merge, so a published array replaces the array rather than being index-merged into it. A deep merge would turn two boards into one that is neither the old nor the new, which is precisely the bug a collection-shaped goof exists to catch and a flat-scalar one could never surface.",
    where: "goof_state_snapshots.data",
    code: "// The platform's entire view of a goof's state.\ndata: text(\"data\", { mode: \"json\" }).$type<unknown>(),",
  },

  devtab: {
    title: "Developer drawer",
    status: "redesign",
    what: "Raw events, the log, and stored state — kept, in a drawer opened from the status bar.",
    how:
      "All three were in the streamer's face in the old panel; the log was even open by default. A JSON dump is developer output, not product UX. It was a tab, then a foot-of-the-rail disclosure; it is a drawer now, opened on request and closed the rest of the time. It stays reachable rather than removed, because this is still the fastest way to see whether a goof is doing what it claims.",
    where: "ControlPanel.tsx · Panes.tsx",
  },

  setuptab: {
    title: "Setup",
    status: "redesign",
    what: "The things you set once: the OBS link, voices, spend, and any values the goof wants.",
    how:
      "A drawer opened from the status bar, the same in Live and Test — these are configured once and the deck is used constantly, so a read-only URL field and a pair of raw text inputs have no business in the path of every mid-stream action. It was a rail disclosure before; a drawer keeps the operating view to one column. Note what stayed on the platform side rather than becoming a goof control: voices are bound here because audio is the platform's end to end.",
    where: "ControlPanel.tsx · Panes.tsx",
  },
};
