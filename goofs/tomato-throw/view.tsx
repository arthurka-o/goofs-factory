import { Anchor, Image, Stage } from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: ViewProps<State>) {
  const visible = state.hits > 0 && !state.cleared;
  const barrage = state.lastCount === 3;
  const fruit = state.tomato === "green"
    ? <Image asset="green" width={540} height={540} alt="Green tomato" />
    : <Image asset="red" width={540} height={540} alt="Ripe tomato" />;
  return (
    <Stage width={1920} height={1080}>
      {visible && <Anchor to={barrage || state.seq % 2 === 1 ? "center" : "top-right"}>{fruit}</Anchor>}
      {visible && barrage && <Anchor to="top-left">{fruit}</Anchor>}
      {visible && barrage && <Anchor to="bottom-right">{fruit}</Anchor>}
    </Stage>
  );
}