import { Anchor, Board, Callout, Cell, Stack, Stage, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  const hasSquares = state.squares.length > 0;
  if (!hasSquares && !state.lastShout) return null;

  const cols = hasSquares ? Math.ceil(Math.sqrt(state.squares.length)) : 1;

  return (
    <Stage>
      <Anchor at="center">
        <Stack direction="column" gap={tokens.space[4]}>
          {hasSquares && (
            <Board cols={cols}>
              {state.squares.map((square, index) => (
                <Cell key={index} label={square.label} marked={square.marked} />
              ))}
            </Board>
          )}
          {state.lastShout && (
            <Callout
              label="Chat shout"
              value={`${state.lastShout.from}: ${state.lastShout.text}`}
            />
          )}
        </Stack>
      </Anchor>
    </Stage>
  );
}