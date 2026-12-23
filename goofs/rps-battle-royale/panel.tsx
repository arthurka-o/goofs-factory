import { ui } from "@goofs/goof-sdk";

export default function Panel() {
  return (
    <ui.screen title="RPS Battle Royale">
      <ui.column gap="sm">
        <ui.row gap="sm">
          <ui.stat id="round" label="Round" bind="state.round" />
          <ui.stat id="alive" label="Alive" bind="state.alive" />
          <ui.stat id="winner" label="Winner" bind="state.winner" />
        </ui.row>
        <ui.slider id="speed" label="Speed" bind="state.speed" action="action.speed" min={1} max={5} step={1} />
        <ui.row gap="sm">
          <ui.button id="start" label="Start" action="action.start" />
          <ui.button id="pause" label="Pause" action="action.pause" />
          <ui.button id="reset" label="Reset" action="action.reset" />
        </ui.row>
        <ui.row gap="sm">
          <ui.button id="slower" label="Slower" action="action.slower" />
          <ui.button id="faster" label="Faster" action="action.faster" />
          <ui.button id="resume" label="Resume" action="action.resume" />
        </ui.row>
      </ui.column>
    </ui.screen>
  );
}
