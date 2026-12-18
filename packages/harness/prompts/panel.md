# Panel

Write `panel.tsx`. The panel is the streamer-facing control surface and it is compiled
statically: the JSX tree is lowered into a declarative panel tree without running the code. Every
element must therefore be a literal `ui.*` element with literal props.

    import { ui } from "@goofs/goof-sdk/panel";

    export default function Panel() {
      return (
        <ui.screen>
          <ui.column>
            <ui.text value="Chat chaos" />
            <ui.stat label="Score" bind="state.score" />
            <ui.slider id="intensity" label="Intensity" bind="state.intensity" min={0} max={10} />
            <ui.button label="Reset" action="action.reset" />
          </ui.column>
        </ui.screen>
      );
    }

Components: `ui.screen`, `ui.row`, `ui.column`, `ui.stack`, `ui.card`, `ui.text`, `ui.stat`,
`ui.button`, `ui.toggle`, `ui.slider`, `ui.select`, `ui.input`, `ui.badge`, `ui.divider`,
`ui.spacer`, `ui.scroll`, `ui.tabs`, `ui.list`

Props are literals. `bind="state.x"` reads state, `action="action.id"` fires a host action.
No conditions, no loops, no computed props, no spread attributes. The panel may only import
`@goofs/goof-sdk`.

Rules:

- Title the panel with the goof name.
- Include every streamer control from `controls.ts` (`ui.toggle` for toggle, `ui.slider` for
  slider, `ui.select` for select, `ui.button` for button, `ui.input` for text). Use the same
  id and label as the control.
- Bound controls read a state field. Handle the matching `control` event in logic and publish
  the value into that state field so the control displays its current value.
- Panel controls and buttons reach logic through the `control` branch of the event loop. A
  button with `action="action.reset"` arrives with `id: "reset"` and `value: true`; there is
  no `action` event type.
- Show at most three status values. Give each a plain-language label the streamer understands
  (for example "Messages read aloud", "Skipped during cooldown", "Last message read aloud").
- Show a state field in the panel when it tells the streamer something useful about the goof.
  Leave internal test bookkeeping in `state.ts`.
