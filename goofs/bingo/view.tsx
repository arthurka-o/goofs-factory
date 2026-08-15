import { Anchor, Board, Cell, Stage } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  const winning = new Set(state.lines.flat());

  return (
    <Stage>
      <Anchor at="center">
        <Board cols={state.size}>
          {state.cells.map((label, index) => (
            <Cell
              key={index}
              label={label}
              marked={state.marked.includes(index)}
              highlighted={winning.has(index)}
            />
          ))}
        </Board>
      </Anchor>
    </Stage>
  );
}
