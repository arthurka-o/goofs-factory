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

Allowed schema keywords: `type`, `properties`, `required`, `additionalProperties` (false only),
`items`, `enum`, `const`, `default`, `description`, `title`, `minimum`, `maximum`,
`exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `nullable`. Any other
keyword is rejected. There are no regular expressions and no formats. Store lists and per-item
records as arrays of objects with fixed keys; object schemas are closed and reject dynamic keys.

`controls.ts` exports the streamer-facing controls:

    export const controls = [
      { id: "intensity", label: "Intensity", kind: "slider", min: 0, max: 10, step: 1, default: 5 },
      { id: "enabled", label: "Enabled", kind: "toggle", default: true },
      { id: "mode", label: "Mode", kind: "select", options: ["calm", "loud"], default: "calm" },
    ];

Kinds: `slider` (needs `min` and `max`), `toggle`, `select` (needs `options`), `button`,
`text`. Control ids match `^[a-z0-9][a-z0-9_]{0,63}$`. A control changes state through the host:
logic receives a `control` event and publishes the value into its own state field when the panel
or overlay shows it.
