import type { GoofContext } from "@goofs/goof-sdk";
import { buildControls, CELL_PREFIX } from "./controls";
import { DEFAULT_CELLS, type State } from "./state";

/**
 * Uses **no capabilities at all** — no chat, no viewer pool, no TTS, no LLM. That is the
 * sharpest property this goof has: a goof touching nothing external is the strongest
 * available evidence that the platform's lifecycle isn't welded to the Twitch socket or the
 * TTS queue, and it is why this one can run in CI on every commit with no credentials.
 */
export default function start(goof: GoofContext<State>) {
  const republish = (next: State) => {
    // Re-declaring on every change is normal, not exceptional: the panel renders whatever
    // the current declaration is, so the board's marks live in the declaration itself.
    goof.controls.declare(buildControls(next));
  };

  republish(goof.state.get());

  goof.controls.onPrefix(CELL_PREFIX, (controlId) => {
    const index = Number(controlId.slice(CELL_PREFIX.length));
    if (!Number.isInteger(index)) return;

    const state = goof.state.get();
    if (index < 0 || index >= state.cells.length) return;

    const marked = state.marked.includes(index)
      ? state.marked.filter((i) => i !== index)
      : [...state.marked, index].sort((a, b) => a - b);

    const next: State = { ...state, marked, lines: winningLines(state.size, marked) };
    void goof.state.publish({ marked: next.marked, lines: next.lines });
    republish(next);
  });

  goof.controls.on("shuffle", () => {
    const state = goof.state.get();
    const cells = shuffle(DEFAULT_CELLS);
    const next: State = { ...state, cells, marked: [], lines: [] };
    void goof.state.publish({ cells, marked: [], lines: [] });
    republish(next);
  });

  goof.controls.on("clearBoard", () => {
    const state = goof.state.get();
    void goof.state.publish({ marked: [], lines: [] });
    republish({ ...state, marked: [], lines: [] });
  });
}

function winningLines(size: number, marked: number[]): number[][] {
  const isMarked = (index: number) => marked.includes(index);
  const lines: number[][] = [];

  for (let row = 0; row < size; row++) {
    const indices = Array.from({ length: size }, (_, col) => row * size + col);
    if (indices.every(isMarked)) lines.push(indices);
  }
  for (let col = 0; col < size; col++) {
    const indices = Array.from({ length: size }, (_, row) => row * size + col);
    if (indices.every(isMarked)) lines.push(indices);
  }

  const down = Array.from({ length: size }, (_, i) => i * size + i);
  if (down.every(isMarked)) lines.push(down);

  const up = Array.from({ length: size }, (_, i) => i * size + (size - 1 - i));
  if (up.every(isMarked)) lines.push(up);

  return lines;
}

function shuffle(cells: string[]): string[] {
  const out = [...cells];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
