import { ui } from "@goofs/goof-sdk";

export default function Panel() {
  return <ui.screen title="Prize Wheel">
    <ui.button label="Spin wheel" action="action.spin" />
    <ui.text bind="state.winner" />
  </ui.screen>;
}
