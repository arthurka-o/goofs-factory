import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

const BOARD_SIZE = 25;

function parseIndex(id: string, prefix: string): number | null {
  if (!id.startsWith(prefix)) return null;
  const raw = id.slice(prefix.length);
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0 || index >= BOARD_SIZE) return null;
  return index;
}

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.onPrefix("board:", async (id) => {
    const index = parseIndex(id, "board:");
    if (index === null) return;

    const state = goof.state.get();
    const cells = state.cells.map((cell, i) =>
      i === index ? { ...cell, marked: !cell.marked } : cell
    );
    await goof.state.publish({ cells });
  });

  goof.controls.onPrefix("cell:", async (id, value) => {
    const index = parseIndex(id, "cell:");
    if (index === null || typeof value !== "string") return;

    const state = goof.state.get();
    const cells = state.cells.map((cell, i) =>
      i === index ? { ...cell, label: value } : cell
    );
    await goof.state.publish({ cells });
  });
}