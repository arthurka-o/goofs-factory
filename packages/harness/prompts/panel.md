# Panel

Write `panel.tsx`. The panel is the streamer-facing control surface and it is compiled
statically into validated ui.* nodes. Compose them with local PascalCase functions:

    import { ui } from "@goofs/goof-sdk";

    function Pad({label, action}: {label: string; action: string}) {
      return <ui.button label={label} action={action} variant="tile" />;
    }

    export default function Panel() {
      return (
        <ui.screen title="Chat chaos">
          <ui.stat label="Score" bind="state.score" />
          <Pad label="Reset" action="action.reset" />
        </ui.screen>
      );
    }

Components: `ui.screen`, `ui.row`, `ui.column`, `ui.stack`, `ui.card`, `ui.text`, `ui.stat`,
`ui.button`, `ui.toggle`, `ui.slider`, `ui.select`, `ui.input`, `ui.badge`, `ui.divider`,
`ui.spacer`, `ui.scroll`, `ui.tabs`, `ui.list`

Use one direct JSX return per component. Pass literal props or forward destructured names.
Omit repeated node IDs or pass distinct IDs. Use static JSX, fixed action IDs and boolean
conditions like visible={{ $bind: "state.ready" }} or button disabled={{ $bind: "state.busy" }}.
Repeat a layout, displays and buttons over rows with unique string IDs:

    <ui.list repeat="state.players" maxItems={12}>
      <ui.button label={{ $bind: "item.name" }} action="action.pick" value={{ $bind: "item.id" }} />
    </ui.list>

Declare pick as a text control and handle its string value by ID. Keep lists separate,
maxItems within 1–64 and the expanded tree within 256 nodes.

Rules:

- Title the panel with the goof name.
- Expose operating controls from controls.ts. Keep ready.* groups and action arguments in Configure.
- Choose button variant primary, secondary or destructive. Add compact or tile for layout,
  e.g. primary-tile. The host assigns shortcuts to unique, non-destructive buttons outside lists.
- Back a tile button with a bundled image by passing a literal alias, for example
  image="sun" for assets/sun.png. Use PNG, JPEG or SVG files under assets/. Pass only
  a unique filename or stem. If two files share a stem, use the filename with its extension.
- For the Reset example, declare `{ id: "reset", label: "Reset", kind: "button" }`
  in controls.ts and handle `event.id === "reset"` in logic.ts. The `action.` prefix belongs to the panel.
- Match input IDs to controls. Use explicit action IDs
  when several buttons send values to one control. Use distinct panel node IDs.
- Bound controls read a state field. Handle the matching `control` event in logic and publish
  the value into that state field so the control displays its current value.
- Panel controls and buttons reach logic through the `control` branch of the event loop. A
  button without a value prop sends true. A button with a value sends that control value; there is
  no `action` event type.
- Show at most three status values. Give each a plain-language label the streamer understands
  (for example "Messages read aloud", "Skipped during cooldown", "Last message read aloud").
- Show a state field in the panel when it tells the streamer something useful about the goof.
  Leave internal test bookkeeping in `state.ts`.
