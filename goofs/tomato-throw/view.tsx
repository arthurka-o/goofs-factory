import { Image, Layer, Stage } from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

// Fill the center and corners first. Bound the number of layers even during a raid.
const first = [[690, 270], [0, 0], [1380, 540], [1380, 0], [0, 540], [330, 230]];
const limit = 36;

export default function View({ state }: ViewProps<State>) {
  const splats = [];
  for (let i = Math.max(0, state.splats - limit); i < state.splats; i++) {
    const slot = i % limit;
    const [left, top] = first[slot] ?? [(slot * 839) % 1381, (slot * 311) % 541];
    splats.push(
      <Layer key={slot} style={{ left, top, width: 540, height: 540, transform: `rotate(${(i * 37 + 35) % 71 - 35}deg)` }}>
        {state.tomato === "green"
          ? <Image asset="green" width={540} height={540} alt="Green tomato" />
          : <Image asset="red" width={540} height={540} alt="Ripe tomato" />}
      </Layer>
    );
  }
  return <Stage width={1920} height={1080}>{splats}</Stage>;
}
