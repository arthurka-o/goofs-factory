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
Represent changing collections as arrays of records.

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

For a behavior with a variable amount, expose one action with bounded integer parameters.
Alongside controls, export static actions matching ActionDefinition. For example:

    export const actions = [{
      id: "throw", label: "Throw tomatoes",
      parameters: [{ id: "count", label: "Tomatoes", min: 1, max: 3, default: 1 }],
      bindings: [{ id: "chat", command: "!tomato" },
                 { id: "points", reward: "Tomato Barrage", values: { count: 3 } }],
    }];

In logic.ts match each approved event once and pass ctx.controls["<binding>_<parameter>"]
(e.g. chat_count) to the shared handler. Fall back to the binding override or parameter default
in scenarios. The harness creates those controls. Use the approved triggers and preserve direct
event handling for gameplay. Omit actions when the goof needs none.
