# OBS Integration

*Status: proposed. No code written. Awaiting approval.*

The platform can reach Twitch, TTS and LLM vendors. It cannot read from or manipulate OBS,
the streaming software. This is the plan for giving it that reach.

The shape is settled by one constraint: our server is remote and the streamer's OBS is on
their own machine, so the server can never open a connection to it. A **local agent** runs on
the streamer's machine, speaks obs-websocket 5 to OBS, and **dials out** to our server over
`wss`. Every other decision below follows from that.

## Decision

OBS joins the **picked set** as a second `PickedId`, beside `twitch`. It is a **vendor
dialect**: a driver that speaks one vendor's protocol, beside the Twitch driver. There is no
second switcher, so there is no "stage" concept to abstract.

The mechanism already exists and fits: a **driver**. A driver is the code that answers when a
goof calls, and the namespace it answers through — `goof.twitch` today, `goof.obs` tomorrow.
Each driver publishes five facts, and those five are the whole registry: `DriverInfo` in
[driver.ts](../packages/goof-sdk/src/driver.ts) carries the id a goof sees, the label the screen
and the prompt use, one sentence for the generation prompt, the contract files that declare the
namespace, and the dotted paths of the driver's own functions that act in public.

A driver's **type** is the only list of what it offers. `ObsContext` is that list for OBS, and
the driver writes its own object against it, so the compiler proves the driver provides exactly
what the type promises. There is no table of names, no tree builder, no string routing and no
cast.

The bundle's declared permission list is gone. A bundle is four files — `state.ts`,
`controls.ts`, `logic.ts` and the optional `view.tsx` — and nothing in it says what it is
allowed to touch. The harness asks the TypeScript program it already builds to typecheck the
bundle whether the bundle calls a function that acts in public
([typecheck.ts](../packages/harness/src/typecheck.ts),
[checks.ts](../packages/harness/src/checks.ts)). The core's one public path is `chat.send`, a
constant in the harness; a driver's own public paths are named in its `DriverInfo.publicActing`,
and the harness fires on them the way it fires on `chat.send`. So OBS's writes are declared in
`OBS_DRIVER_INFO.publicActing` and refused by the same check.

Making OBS a neutral group instead would inline `obs.d.ts` into every prompt, advertise a
write-capable surface to every generated bundle, and leave the check with nothing to refuse.

OBS is not a switcher, so the word "platform" would stretch. The vocabulary is **picked**: a
`PickedId` names a driver a goof picked, the pick is a list of them, and the list is the
definition row's `picked` column
([schema.ts](../packages/db/src/schema.ts)). `PickedId` lives in
[twitch.ts](../packages/goof-sdk/src/twitch.ts) today, and a second driver means it must move to
a file of its own, `packages/goof-sdk/src/picked.ts`: it is the union of every driver's id, and
a file named after one vendor cannot hold that. The driver's `summary` carries the nuance
instead.

The surface is small and asymmetric: ten reads, five writes, nine subscriptions, each mapped to
one obs-websocket 5.x request type. There is no `get` — OBS truth is a round trip, so every
function is a call or an event. Every write is a single scalar and reverts from one captured
previous value.

The enforcement point is the **runtime**, between the driver's write function and the agent
socket: an allowlist of request types, a per-instance write mode, a rate limit, and a revert
journal. The agent re-checks the same allowlist as a backstop. The control panel is the
streamer-facing half of the approval gate but is never the enforcement point, because the
panel's socket is authenticated by the overlay token
([ControlPanel.tsx](../apps/web/src/app/control/[instanceId]/ControlPanel.tsx)), and that token
travels in the Browser Source URL.

The agent authenticates with a hashed bearer token minted from a short-lived pairing code, and
speaks obs-websocket 5 to `ws://127.0.0.1:4455` locally. **The OBS password never leaves the
streamer's machine** — the server has no use for it, because the agent performs the SHA256
challenge/response locally and the server only ever sends allowlisted request types whose
payloads the driver builds itself.

One agent per streamer. The runtime routes by `streamerId`, exactly as
[TwitchSources](../apps/runtime/src/platform/twitch.ts) routes by streamer, so many goofs and
one agent needs no new concept.

Commands in flight when the socket drops are **failed, never queued**. A write whose response
never arrived stays marked unconfirmed, and undo is offered only for confirmed entries:
replaying a revert for a write that never landed would itself change OBS.

## The `goof.obs` surface

The list is the type. `ObsContext`, in the SDK, is the only statement of what the namespace
offers, and `OBS_DRIVER_INFO` is typed `DriverInfo<DeclaredPaths<ObsContext>>`, so the paths
it names are checked against that type. The table below is the protocol mapping, not a
registry: one row per function of the type, and the obs-websocket 5.x request it turns into.
Whether a function is a call or an event is in the type — a call returns a promise, an event
takes a handler and returns an unsubscribe.

| Function | obs-websocket request / event |
|---|---|
| `scenes.list()` | `GetSceneList` |
| `scenes.current()` | `GetCurrentProgramScene` |
| `scenes.items({scene})` | `GetSceneItemList` |
| `inputs.list()` | `GetInputList` |
| `inputs.mute({input})` | `GetInputMute` |
| `inputs.volume({input})` | `GetInputVolume` |
| `filters.list({source})` | `GetSourceFilterList` |
| `stream.status()` | `GetStreamStatus` |
| `record.status()` | `GetRecordStatus` |
| `agent.status()` | server-side link state |
| `scenes.switchTo({scene})` | `SetCurrentProgramScene` |
| `items.setEnabled({scene,item,enabled})` | `SetSceneItemEnabled` |
| `inputs.setMute({input,muted})` | `SetInputMute` |
| `inputs.setVolume({input,mul})` | `SetInputVolume` |
| `filters.setEnabled({source,filter,enabled})` | `SetSourceFilterEnabled` |
| `scenes.onChange` | `CurrentProgramSceneChanged` |
| `scenes.onListChange` | `SceneListChanged` |
| `items.onEnabled` | `SceneItemEnableStateChanged` |
| `inputs.onMute` | `InputMuteStateChanged` |
| `inputs.onVolume` | `InputVolumeChanged` |
| `filters.onEnabled` | `SourceFilterEnableStateChanged` |
| `stream.onChange` | `StreamStateChanged` |
| `record.onChange` | `RecordStateChanged` |
| `agent.onChange` | server-side link up/down |

The five writes are the whole of what this driver acts in public, and they are declared
once, on the driver info:

```ts
publicActing: [
  "scenes.switchTo",
  "items.setEnabled",
  "inputs.setMute",
  "inputs.setVolume",
  "filters.setEnabled",
],
```

The harness prefixes the driver's id, so the paths it resolves against the context type are
`obs.scenes.switchTo` and the rest. A bundle that calls one of them without an approved
sentence marked *posts as the streamer* is reported by the same check that reports
`chat.send` — there is no second rule, and no declared permission list to keep in step with
the code.

Every write resolves `ObsResult { ok: boolean; why?: "denied" | "vetoed" | "offline" |
"rate-limited" | "failed"; detail?: string }` and **never rejects**: an un-awaited rejection
from generated code would be an unhandled rejection in the runtime. Offline reads resolve to a
neutral value plus one log line, matching the no-source path in the Twitch driver
([driver.ts](../packages/integrations/twitch/src/driver.ts)).

### Not exposed, and why

- `StartStream`/`StopStream`, `StartRecord`/`StopRecord`, `StartVirtualCam`/`StopVirtualCam`,
  `ToggleReplayBuffer` — they end or start the streamer's income. Reading their status is
  enough.
- `SetInputSettings`/`GetInputSettings` — a browser source's `url`, a media source's
  `local_file`: arbitrary local file read and exfiltration, including rewriting our own
  overlay URL. `GetStreamServiceSettings`/`SetStreamServiceSettings` is the stream key.
- `CreateScene`/`RemoveScene`/`CreateInput`/`RemoveInput` and the source-filter and
  scene-item equivalents — structural mutation with no undo and no cleanup story.
- `SetSceneItemTransform` — a bad transform hides the streamer's whole scene, and a partial
  transform object has no clean revert. This is the obvious next version, once partial
  transform undo is designed.
- `GetSourceScreenshot` — reads the streamer's screen (webcam, desktop, a password manager)
  and pushes megabytes through our relay.
- `CallVendorRequest`, `TriggerHotkeyByName`, `TriggerHotkeyByKeySequence`,
  `BroadcastCustomEvent`, `SetPersistentData`, `OpenInputPropertiesDialog` — untyped proxies
  for the entire surface, including the parts above.

## Safety

A read's worst outcome is a wrong answer. A write's is a visible change on a live broadcast,
mid-sentence, to viewers. So reads carry a deadline and a size cap; writes carry an allowlist
of exactly five request types, a per-instance mode, a rate limit, and a journal entry written
*before* the request goes out.

The approval-gated action loop the catalog calls for
([Goof Catalog.md](Goof%20Catalog.md), §5) becomes a platform affordance. The queue is written
generically — `{ id, instanceId, driverId, name, summary, args, createdAt, expiresAt }` —
and OBS writes bind to it. A second consumer is plausible but not built; if none arrives, the
queue folds into the OBS gate.

Per instance, the write mode is `off` (the default for every row that exists), `approve`, or
`auto`:

- `off` — the write resolves `{ ok: false, why: "denied" }` and logs once.
- `approve` — the write becomes a proposal on the instance socket; the call resolves when the
  streamer answers, or after 30 s as `{ ok: false, why: "vetoed" }`. **A timeout is a veto.**
- `auto` — the write goes straight through, journaled.

**Revert.** The runtime keeps a per-instance ring of 32 entries `{ name, args, previous,
confirmed }`, where `previous` is read through the same source immediately before the write.
The panel offers *Undo last* and *Panic*; panic sets the instance to `off` and replays
confirmed entries backwards. Both are platform actions, so the revert path never depends on
generated code. The journal is in memory: after a restart the streamer has already fixed it by
hand, and persisting it would only create a stale-replay hazard.

**Rate limit.** Per instance: 5 writes per 10 s with a 30-per-minute ceiling, reads 20/s. Over
budget resolves `{ ok: false, why: "rate-limited" }`. A proposal storm cannot flood the panel
either.

**Agent drops mid-write.** In-flight requests fail `offline` at their deadline (writes 5 s,
reads 3 s). Nothing is queued for replay — a scene switch arriving three minutes late is worse
than one that never arrives. The journal entry stays unconfirmed and the panel shows it as
"unknown — check your OBS". On reconnect the agent re-reads a full snapshot so the panel can
show current truth beside each unconfirmed entry.

## Trust boundary

**Pairing.** The streamer clicks *Connect OBS*; the runtime mints an 8-character code, stores
`sha256(code)` with a 10-minute expiry, and shows it once. `goofs-agent pair <code>` calls
`POST /api/agent/pair` and receives a 256-bit agent token and the `wss` URL. The agent stores
the token in its own config (OS keychain where available, else a `0600` file).

**Storage.** The server stores `sha256(token)`, hashed rather than encrypted, because the
server must compare it and never reproduce it. That is the opposite of the Twitch tokens in
[crypto.ts](../packages/db/src/crypto.ts), which are AES-256-GCM because we replay them to
Twitch. One row per streamer; re-pairing replaces the hash, which is also the rotation
mechanism. A second agent for the same streamer is refused with `409` — two writers on one
OBS is a coherence problem, not a feature.

**Transport.** `wss://runtime.<domain>/agent`, TLS terminated by the existing Caddy. No
`--insecure` flag on the agent.

**The split.** The agent is trusted to hold its token, speak obs-websocket, and report what OBS
said. The server verifies the token, that the token's streamer owns the instance a command
names, that every command is on the allowlist with fields the driver itself constructed, and
that reported events fit the schema and size caps. The server never trusts the agent to
enforce the write gate.

## Transport protocol

One JSON WebSocket, agent to server. Server to agent: `{ t: "hello", v, agentId }`,
`{ t: "req", id, op, data, deadlineMs }`, `{ t: "cancel", id }`, `{ t: "ping", at }`. Agent to
server: `{ t: "ready", v, obs: { version, rpcVersion, availableRequests } }`,
`{ t: "res", id, ok, data | code, comment }`, `{ t: "evt", type, data }`,
`{ t: "obs", state: "up" | "down", detail }`, `{ t: "pong", at }`.

`code` and `comment` pass obs-websocket's `requestStatus` through unchanged (100 Success, 204
UnknownRequestType, 207 NotReady, 600 ResourceNotFound). Correlation is a server-minted uuid in
a per-connection in-flight map with a deadline timer, capped at 32 in flight and 64 KB per
message.

Reconnection: agent to server with exponential backoff 1 s to 30 s plus jitter; agent to OBS
separately, 1 s to 10 s. A `SessionInvalidated` close (4011) from OBS must **not**
auto-reconnect — the streamer kicked us.

Routing lives in a `Map<streamerId, AgentConnection>`; an OBS source is bound to its streamer,
mirroring `TwitchSources.platformFor(streamerId)`. Writes to the same target from two goofs of
one streamer are serialized by a per-target mutex, so the journal stays coherent.

## The obs-websocket facts the agent depends on

The agent speaks 5.x to `ws://127.0.0.1:4455` and nothing else.

- **Opcodes.** 0 `Hello`, 1 `Identify`, 2 `Identified`, 5 `Event`, 6 `Request`,
  7 `RequestResponse`. The agent sends 1, 6 and 5-forwards; it reads 0, 2, 5 and 7.
- **Authentication.** The server's challenge is `base64(sha256(password + salt))`; the answer
  is `base64(sha256(base64secret + challenge))`. Both hashes happen on the streamer's machine.
- **Subscriptions** are one bitmask, not a list: Scenes `1 << 2`, Inputs `1 << 3`,
  Filters `1 << 5`, Outputs `1 << 6`, SceneItems `1 << 7`. The agent subscribes to those
  five categories and never to a high-volume intent such as InputVolumeMeters.
- **Close codes.** 4009 is a failed authentication and 4011 is `SessionInvalidated`: the
  streamer kicked the agent, so the agent must not reconnect. 4010 is an unsupported RPC
  version, which is a version problem, not a network one.
- **Version drift.** 5.7 adds canvases and `sceneUuid` fields that a 5.1 plugin rejects. The
  agent uses name-based fields, tolerates unknown response fields, and reads
  `GetVersion.availableRequests` before issuing anything, so a request a plugin does not
  have is refused rather than sent.

## Repo layout

New:

    apps/agent/                                  # the only process on the streamer's machine
      src/index.ts        # CLI: pair, run, --help (usage text, no README)
      src/obs-client.ts   # op 0/1/2 handshake, auth string, op 6/7 correlation, op 5 forwarding
      src/link.ts         # server socket, backoff, ready/res/evt
      src/config.ts       # token and OBS password storage
    packages/integrations/obs/                   # @goofs/obs
      src/driver.ts       # OBS_DRIVER_INFO, createObsDriver
      src/allowlist.ts    # frozen request-type and field allowlist, imported by driver and agent
      src/protocol.ts     # the server/agent wire types, one definition
      src/source.ts       # ObsSource over an AgentConnection
      src/simulated.ts    # SimulatedObsSource, for rehearsal and tests
      src/router.ts       # ObsSourceRouter, the test/live axis
    packages/goof-sdk/src/obs.ts                 # ObsContext, ObsResult, ObsEvent, ObsSource, ObsTestSteps
    packages/goof-sdk/src/picked.ts              # PickedId, moved out of twitch.ts
    apps/runtime/src/obs/{agents,sources,gate,journal}.ts
    apps/runtime/src/approvals/queue.ts
    apps/web/src/app/api/agent/pair/route.ts
    apps/web/src/app/control/[instanceId]/ObsCard.tsx
    goofs/obs-status/                            # the shipped contract goof

Changed:

    packages/goof-sdk/src/{index,twitch,context,testing}.ts   # barrel, moved PickedId, obs member, test steps
    packages/platform-primitives/src/{context,testing}.ts       # the driver factories arrive as dependencies
    apps/runtime/src/{index,goof/instance}.ts                  # register the driver, build it for an instance
    apps/runtime/scripts/harness.ts
    apps/runtime/test/harness.ts
    apps/web/src/lib/integrations.ts                           # the OBS entry, and the default pick
    packages/db/src/schema.ts                                  # the write mode column and the agent row
    packages/harness/src/surface.ts                            # the boundary slot, and nothing else

`packages/goof-sdk/src/index.ts` reaches `src/obs.ts`, so `deriveSurface` emits
`obs.d.ts` beside it, and `OBS_DRIVER_INFO.declarations` names exactly `["obs.d.ts"]`. Miss
the barrel export and the harness throws, because it checks every declaration a driver names
against what the contract packages emit
([surface.ts](../packages/harness/src/surface.ts)). A registered-but-unpicked OBS driver puts
`obs.d.ts` in the skip set, so prompts for `[]` and `["twitch"]` do not carry it.

`packages/platform-primitives/src/{context,testing}.ts` take the driver factories as
dependencies — the shape `deps.twitch` already has — instead of importing a vendor package,
so `packages/platform-primitives/package.json` drops `@goofs/twitch`. A shared package that
names one vendor is the boundary the codebase exists to keep; with two drivers it would name
both. The driver's own type comes from the SDK, which already carries `TwitchContext`.

`apps/runtime/src/index.ts`, `apps/runtime/scripts/harness.ts` and
`apps/runtime/test/harness.ts` register `OBS_DRIVER_INFO` beside `TWITCH_DRIVER_INFO`.
`packages/harness/src/typecheck.ts` and `packages/harness/src/checks.ts` already read the
driver registry and need no change.

The SDK's `GoofContext` gains an `obs` member beside its `twitch` member, and the test
handle gains the OBS steps beside the Twitch ones. That is the vendor line the SDK already
carries: `TwitchContext` lives there today, so `ObsContext` lives there too, and the SDK
barrel is one of the two contract packages a bundle may import
(`CONTRACT_PACKAGES` in [surface.ts](../packages/harness/src/surface.ts)).

## Prompt impact

Moves bytes for **every** prompt: one line in `context.d.ts` for the `obs` member, the
OBS test steps in `testing.d.ts`, and one block for `picked.d.ts` — the union of driver ids
moves out of `twitch.ts`, so it is emitted for every prompt instead of only for a goof that
picked Twitch.

Moves bytes **only** for obs-picking sets: `obs.d.ts` in the surface, one line in the reach
slot (`- goof.obs`), and the picked slot's sentence, which reads *"This goof picked Twitch and
OBS."* followed by each driver's summary. The reach slot carries one line per group a goof can
reach, and a registered driver nobody picked contributes nothing to it.

Moves **nothing**: the harness's contract source, which is synthesized and never prompt text;
the runtime; the agent; the database.

**The contract source changes shape, though.** The pick is a list of `PickedId`s and the
harness enumerates every subset of it when it builds the source a bundle is typechecked
against, so a second picked id changes that source. With `["twitch", "obs"]` the start
function may be typed `GoofContext<State>`, `GoofContext<State, "obs">`,
`GoofContext<State, "twitch">` or `GoofContext<State, "obs" | "twitch">` — and a bundle that
types its context as a driver it did not pick does not compile.

**The triage boundary is the trap.** [triage.md](../packages/harness/prompts/triage.md)
asserts *"The overlay cannot see or change what is beneath it: not the webcam, not the game
capture, not the scene"*, which becomes false once OBS is picked, and it would return
`cannot_build` for exactly the goofs we now support. That paragraph moves into a new slot
computed in `surface.ts`: today's text verbatim when no picked driver declares a public path,
and the driver's own sentence when one does. The condition is `publicActing` being non-empty,
so `[]` and `["twitch"]` render byte-identical text.

**The policy** in [knowledge-base.md](harness/knowledge-base.md) — *prefer the browser source* —
becomes `OBS_DRIVER_INFO.summary`, the only place it can have teeth: *"Prefer the overlay.
Reach for OBS only when the bit needs the streamer's own scenes, sources or audio; a write
changes a live broadcast and may be held for approval."* The picked slot already renders every
chosen driver's summary, so the policy reaches the triage prompt through the slot that exists.
That also answers the open question in that file: policies attach per driver, in the driver's
voice.

**No writes slot.** The five OBS write paths live on the driver info, so the prompt needs no
slot listing them: the harness derives from the program whether the bundle calls one, and the
prompt says what it already says — a function that acts in public needs an approved sentence
marked *posts as the streamer*. What the prompt must add is the OBS sentence itself, which is
the driver's summary, and the boundary paragraph above.

## The creation screen

The create endpoint returns no list of options. The list of integrations is static content in
the web app ([integrations.ts](../apps/web/src/lib/integrations.ts)), and the backend only
validates the ids the browser submits against the registry
([http-server.ts](../apps/runtime/src/http-server.ts)). So OBS is one more entry in that file:
id `obs`, a name, a blurb and a hand-drawn mark, beside the Twitch entry.

One consequence: `DEFAULT_PICKED` there is "every driver that can be picked", so a second
pickable driver is picked by every new goof unless the list says otherwise. OBS must be
opt-in — a write-capable driver in the reach list of every prompt is exactly what the
decision section refuses — so the site's list needs one more fact: pickable, but not picked by
default.

## Testing

- **Fake obs-websocket**: a `ws` server that sends op 0 with a fixed salt and challenge, asserts
  the op 1 auth string, replies op 2, answers op 6 from a table, and emits op 5 on demand.
  Covers a wrong password closing with 4009, `requestId` correlation, and 4011 not
  reconnecting.
- **Fake agent**: an in-process `AgentConnection`. Covers allowlist rejection before the
  request leaves the runtime, the three gate modes, the rate limit, journal and undo,
  unconfirmed on drop, routing by streamer, second-agent refusal.
- **Agent tests**: pairing, backoff, in-flight drop, reconnect snapshot.
- **Contract goof** `goofs/obs-status/` with a runtime contract test in the shape of
  [contract-twitch.test.ts](../apps/runtime/test/contract-twitch.test.ts), driven through
  `SimulatedObsSource` and `ObsTestSteps`. This is why `ObsTestSteps` is required rather
  than optional: a shipped contract goof cannot be tested without it.
- **e2e**: arm, propose, approve, applied, undo, with the fake agent injected through a test
  seam.

## Milestones

**M1 — the wire and the allowlist, no goof surface.** The agent, the protocol and allowlist,
the runtime's agent registry and `/agent` route, the two tables, pairing. *Accepts:* agent,
obs and runtime suites green; a fake agent pairs and a `GetSceneList` round trip succeeds; a
request type off the allowlist is refused before it leaves the runtime.

**M2 — the driver, with reads.** The SDK's OBS type and the moved `PickedId`, the barrel, the
context and testing surfaces, `OBS_DRIVER_INFO` and `createObsDriver`, the simulated source
and router, the platform-primitives wiring, the web picker, the contract goof and its test. The
`GoofContext` shape changes, so `SDK_VERSION` goes from 8 to 9 and every stored bundle is
flagged for regeneration. *Accepts:* harness, platform-primitives and runtime suites green; the
prompt diff reviewed line by line.

**M3 — writes behind the gate.** The five write functions and their `publicActing` entries,
the gate and journal, the approval queue, the per-instance mode column, the runtime events and
platform actions, the panel card. *Accepts:* runtime suite green across the three modes, the
rate limit, undo, unconfirmed on drop and panic; web and e2e suites green; a bundle that calls
an OBS write without an approved sentence reported by the harness.

**M4 — the triage boundary and the policy.** The boundary slot, the summary sentence. *Accepts:*
the `none` and `twitch` triage prompts are byte-identical to M2's; three OBS descriptions
triage `build` when OBS is picked and `cannot_build` when it is not.

**M5 — distribution and rotation.** Packaging, `--help`, token rotation, a visible connection
line. *Accepts:* a manual pass on one machine.

Then the whole workspace: `pnpm typecheck && pnpm test && pnpm lint`.

The order is by risk, not by size. M1 proves the trust boundary with no generated code in the
loop. M2 proves the part that can break every existing goof — the driver and the prompt —
before a single write exists. M3 adds the dangerous half once reads work.

## Open questions

- Is OBS picked by default on the creation screen? `DEFAULT_PICKED` says every pickable driver
  today, and OBS should be opt-in, so the site's list needs to say so.
- Does the write mode live on the instance row, or in its own table beside the agent row? One
  row per instance is the simplest thing that works, and the agent row is per streamer.
- Is the approval queue generic, or does it fold into the OBS gate? A second consumer is
  plausible but not built.
- Does the OBS driver's `summary` carry the whole "prefer the overlay" policy, or does a
  policy need a slot of its own when a second driver has one?
- Does the runtime need a per-target mutex, or does the agent serialize? The journal is only
  coherent if the writes are ordered, and the ordering has to live somewhere both goofs can
  see.

## What this refuses

No OBS write without a per-instance arm. No stream, record or virtual-cam start or stop. No
source creation or removal. No settings objects. No screenshots. No vendor requests or hotkeys.
No OBS password on the server. No inbound connection to the streamer's machine. No queueing
commands across a disconnect. No automatic replay of unconfirmed writes. No second agent per
streamer. No generic "run any obs-websocket request" escape hatch. No OBS-specific logic in
`@goofs/platform-primitives` — the SDK carries the `ObsContext` type, as it carries
`TwitchContext`, and nothing else. No compatibility shim or migration path, because none of
this has ever run.

## Risks

1. In `auto` mode a goof can still write something the streamer hates. The gate narrows blast
   radius; it does not remove it.
2. Two goofs of one streamer can fight over one scene item. The mutex serializes; it does not
   arbitrate intent.
3. The streamer's own hand can move a source between our read and our write, so `previous` can
   be stale and undo can restore something they have since changed.
4. obs-websocket version drift: 5.7 adds canvases and `sceneUuid` fields a 5.1 plugin rejects.
   The agent uses name-based fields, tolerates unknown response fields, and checks
   `GetVersion.availableRequests` before issuing anything.
5. The agent is a new attack surface on the streamer's machine and a new distribution problem.
   A stolen token grants allowlisted OBS control from anywhere; rotation and a visible connection
   line are the mitigations, and packaging is not designed here.
6. Chat-driven OBS writes at chat rate will feel laggy under a five-per-ten-seconds budget. That
   is the trade the DougDoug bit wants relaxed, and it is a product decision.
7. The SDK's `GoofContext` grows a member per vendor, and the prompt bytes move for every
   existing goof, so every stored bundle is flagged for regeneration. Free only because nothing
   is deployed.
8. `deriveSurface` reads module-level registry state, so registering a second driver in one
   test file changes behaviour process-wide. An existing hazard, now with two drivers to trip
   on.
