import type { ControlDescriptor } from "@goofs/goof-sdk";

const board: ControlDescriptor = {
  id: "board",
  kind: "grid",
  label: "Board",
  group: "Board",
  rows: 5,
  cols: 5,
  cells: Array.from({ length: 25 }, (_, i) => ({
    id: String(i),
    label: String(i + 1),
  })),
};

const squareText: ControlDescriptor[] = Array.from({ length: 25 }, (_, i): ControlDescriptor => ({
  id: `cell:${i}`,
  kind: "text",
  label: `Square ${i + 1}`,
  placeholder: "Write square...",
  defaultValue: "",
}));

export const controls: ControlDescriptor[] = [board, ...squareText];