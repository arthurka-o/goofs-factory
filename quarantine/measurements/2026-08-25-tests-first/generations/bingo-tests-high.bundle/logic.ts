import type { ControlDescriptor, GridCell, GoofContext } from "@goofs/goof-sdk";
import { controls as initialControls } from "./controls";
import type { Square, State } from "./state";

const BOARD_PREFIX = "board:";

function parseSquares(raw: string): string[] {
  return raw
    .replace(/\\n/g, "\n")
    .split(/\r?\n|\r/)
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
}

export default function start(goof: GoofContext<State>) {
  function declareControls(squares: Square[]) {
    const descriptors: ControlDescriptor[] = [...initialControls];

    if (squares.length > 0) {
      const cols = Math.ceil(Math.sqrt(squares.length));
      const rows = Math.ceil(squares.length / cols);
      const cells: GridCell[] = Array.from({ length: rows * cols }, (_, i) => ({
        id: String(i),
        label: squares[i]?.label ?? "",
        state: squares[i]?.marked ? "marked" : undefined,
      }));

      descriptors.push({
        id: "board",
        kind: "grid",
        label: "Bingo board",
        rows,
        cols,
        cells,
        group: "Board",
      });
    }

    goof.controls.declare(descriptors);
  }

  declareControls(goof.state.get().squares);

  goof.controls.on("squares", (value) => {
    const raw = typeof value === "string" ? value : "";
    const squares = parseSquares(raw).map((label) => ({ label, marked: false }));
    void goof.state.publish({ squares, lastShout: null });
    declareControls(squares);
  });

  goof.controls.onPrefix(BOARD_PREFIX, (id) => {
    const index = Number(id.slice(BOARD_PREFIX.length));
    if (!Number.isInteger(index)) return;

    const current = goof.state.get();
    if (index < 0 || index >= current.squares.length) return;

    const squares = current.squares.map((square, i) =>
      i === index ? { ...square, marked: !square.marked } : square
    );
    void goof.state.publish({ squares });
    declareControls(squares);
  });

  goof.chat.onMessage((msg) => {
    const current = goof.state.get();
    const text = msg.text.trim().toLowerCase();
    const squareIndex = current.squares.findIndex(
      (square) => square.label.trim().toLowerCase() === text
    );

    if (squareIndex === -1) return;

    void goof.state.publish({
      lastShout: {
        from: msg.displayName,
        text: msg.text,
        squareIndex,
      },
    });
  });
}