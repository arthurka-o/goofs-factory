# State and controls

Write `state.ts` and `controls.ts`.

`state.ts` exports a JSON Schema for the durable state and the TypeScript state type. The schema
is the contract the host validates every publish against, so it must be exact:

    export type State = {
      score: number;
      label: string;
    };

    export const stateContract = {
      id: "chat-chaos-meter",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["score", "label"],
        properties: {
          score: { type: "number", minimum: 0 },
          label: { type: "string", maxLength: 64 },
        },
      },
    };

Use the generated state constraints, with additionalProperties: false for objects.
Represent changing collections as arrays of records. Use one string for each type. For example,
`number | null` uses `{ type: "number", nullable: true }` in the schema.

`controls.ts` exports the streamer-facing controls:

    export const controls = [
      { id: "intensity", label: "Intensity", kind: "slider", min: 0, max: 10, step: 1, default: 5 },
      { id: "enabled", label: "Enabled", kind: "toggle", default: true },
      { id: "mode", label: "Mode", kind: "select", options: ["calm", "loud"], default: "calm" },
    ];

Use stable control ids. Provide numeric slider bounds and a non-empty list of strings for
select options. Keep editable values in controls and rendered values in state.

Use group "ready.setting" for setup toggles, selects, text and sliders. For "ready.audio" and "ready.image"
selects, give each slot distinct bundled asset names as string options. For "ready.voice"
selects, give each role distinct voice aliases and pass the selected alias to ctx.tts.speak
as voice. Choose valid defaults. Read assignments from ctx.controls; use separate buttons
for live triggers. Configure choices apply to new rehearsals and fresh starts.

For editable wheel slices, prizes or prompts, declare one ordered text collection:

    { id: "slices", label: "Wheel slices", group: "ready.setting", kind: "collection",
      min: 2, max: 24, default: ["Encore", "Swap seats", "Wild card"] }

Use integer counts 1 <= min < max <= 64 and a default array within those bounds.
Each entry is one nonblank line up to 128 UTF-16 units. Configure lets the streamer
add, remove, reorder and rename entries. Read ctx.controls.slices as string[].
Derive the draw range and displayed slices from the same pinned list. Preserve
duplicates by index and render entries as plain text.

Handle an exact, fixed chat trigger directly in logic.ts, comparing event.message.body to
the literal message. It needs no action or setting. The host generates ready.trigger and
ready.argument controls from actions; declare only your own controls in the controls array.

For a behavior with a variable amount, expose one action with bounded integer parameters.
Alongside controls, export static actions matching ActionDefinition. Use editable: true for
approved command and Twitch reward triggers; leave other command and reward bindings static. For example:

    export const actions = [{
      id: "throw", label: "Throw tomatoes",
      parameters: [{ id: "count", label: "Tomatoes", min: 1, max: 3, default: 1 }],
      bindings: [
        { id: "chat", command: "!tomato", editable: true, cooldown: 5, globalCooldown: 0, audience: "Everyone" },
        { id: "cheer", cheer: 100, enabled: false },
        { id: "points", reward: "Tomato Barrage", editable: true, values: { count: 3 } },
      ],
    }];

Editable command bindings add ready.trigger controls <binding>_enabled (toggle, default true),
<binding>_command (text), <binding>_audience (Everyone, Nobody, or selected roles),
<binding>_cooldown and <binding>_global_cooldown (integer sliders 0..3600, default 0). Editable
reward bindings add <binding>_reward_id (text, default "") and <binding>_reward_title (text,
default the binding's reward title) ready.trigger controls with the action and reward metadata;
static reward bindings add no trigger controls. Cheer bindings add <binding>_enabled and
<binding>_bits (integer slider 1..1000000). Commands match !name with 1-32 letters, digits or
underscores. Every binding keeps its ready.argument slider controls for each parameter; cheer
argument controls carry cheer metadata.

For chat, allow Everyone, deny Nobody, and split other audience values on " or " to match
any selected role (Subscribers, VIPs, Moderators in that order). Count a message once even
when several roles match. Apply the same checks to parsed commands.

Studio owns the on/off switch for every binding and filters disabled inputs before delivery.
Use distinct commands and rewards for independent triggers. In logic.ts read the pinned controls
from ctx.controls and match each approved event once. Match <binding>_command, apply
<binding>_audience and the per-viewer and global cooldowns, and compare cheer amounts with
<binding>_bits before passing
ctx.controls["<binding>_<parameter>"] (e.g. chat_count) to the shared handler. For editable
rewards, read <binding>_reward_id and <binding>_reward_title: when the pinned id is non-empty,
match it only against payload.rewardId; when the id is empty, fall back to matching the title from
<binding>_reward_title against the redemption's reward title. Treat rewards as read-only
selections and match only incoming redemptions. Fall back to the binding override or parameter
default in scenarios. The harness creates those controls; handle cooldown, roles and cheers
explicitly in the shared handler and call it once per activation. Use the approved triggers and
preserve direct event handling for gameplay. Omit actions when the goof needs none.
