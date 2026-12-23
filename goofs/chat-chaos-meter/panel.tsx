import { ui } from "@goofs/goof-sdk";

export default function Panel() {
  return (
    <ui.screen title="Chat Chaos Meter">
      <ui.column gap="sm">
        <ui.row gap="sm">
          <ui.stat id="meter" label="Chaos" bind="state.meter" />
          <ui.stat id="peak" label="Peak" bind="state.peak" />
          <ui.stat id="alerts" label="Alerts" bind="state.alerts" />
        </ui.row>
        <ui.slider id="threshold" label="Threshold" bind="state.threshold" action="action.threshold" min={5} max={100} step={5} />
        <ui.row gap="sm">
          <ui.button id="reset" label="Reset" action="action.reset" />
          <ui.button id="threshold_down" label="Threshold down" action="action.threshold_down" />
          <ui.button id="threshold_up" label="Threshold up" action="action.threshold_up" />
        </ui.row>
      </ui.column>
    </ui.screen>
  );
}
