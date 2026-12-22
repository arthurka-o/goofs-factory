import { ui } from "@goofs/goof-sdk";

export default function Panel() {
  return (
    <ui.screen title="Tomato Throw">
      <ui.row gap="sm">
        <ui.button id="throw" label="Throw tomato" action="action.throw" image="red" />
        <ui.button id="clear" label="Clear splat" action="action.clear" />
        <ui.stat id="hits" label="Hits" bind="state.hits" />
      </ui.row>
    </ui.screen>
  );
}