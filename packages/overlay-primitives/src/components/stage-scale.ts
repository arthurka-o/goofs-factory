import { createContext } from "react";

// ResizeObserver reports layout boxes, not the CSS transform applied by Stage.
export const StageScale = createContext(1);
