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

Components: `ui.screen`, `ui.row`, `ui.column`, `ui.stack`, `ui.card`, `ui.text`,
`ui.stat`, `ui.button`, `ui.toggle`, `ui.slider`, `ui.select`, `ui.input`, `ui.badge`,
`ui.divider`, `ui.spacer`, `ui.scroll`, `ui.tabs`, `ui.list`.

Props are literals. `bind="state.x"` reads state, `action="action.id"` fires a host action.
No conditions, no loops, no computed props, no spread attributes. The panel may only import
`@goofs/goof-sdk`.
