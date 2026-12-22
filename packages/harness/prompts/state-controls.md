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

For assignments before a run, use group "ready.setting" on toggles or selects, or group
"ready.voice", "ready.audio" or "ready.image" on selects. Offer supported voice IDs or matching bundled asset names
as string options. Choose a valid default. Read the assignment from ctx.controls; use a
separate button for the live trigger. Ready choices apply to new rehearsals and fresh starts.
