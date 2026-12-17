import { ui } from "@goofs/goof-sdk";

export default function Panel() {
  return (
    <ui.screen title="Sub Goal Tracker">
      <ui.column gap="sm">
        <ui.row gap="sm">
          <ui.stat id="progress" label="Progress" bind="state.progress" />
          <ui.stat id="goal" label="Goal" bind="state.goal" />
          <ui.stat id="milestones" label="Goals cleared" bind="state.milestones" />
        </ui.row>
        <ui.slider id="goal_slider" label="Goal" bind="state.goal" action="action.goal" min={1} max={100} step={1} />
        <ui.row gap="sm">
          <ui.button id="reset" label="Reset" action="action.reset" />
          <ui.button id="goal_down" label="Goal down" action="action.goal_down" />
          <ui.button id="goal_up" label="Goal up" action="action.goal_up" />
        </ui.row>
      </ui.column>
    </ui.screen>
  );
}
