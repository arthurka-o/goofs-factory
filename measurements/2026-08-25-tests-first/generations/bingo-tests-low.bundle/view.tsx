import { Anchor, Board, Cell, Stage, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="center">
        <Board cols={5} gap={tokens.space[2]}>
          {state.cells.map((cell, index) => (
            <Cell key={index} label={cell.label || undefined} marked={cell.marked} />
          ))}
        </Board>
      </Anchor>
    </Stage>
  );
}