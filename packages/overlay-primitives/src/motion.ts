import type { CSSProperties } from "react";
import { tokens } from "./tokens";

/** Views trigger transitions by name; they must not hand-roll animation or define their own keyframes. */
export type MotionName = "enter" | "exit" | "emphasis" | "settle";

/**
 * The keyframes the named motions use. The stage injects them once, so a view never carries
 * animation of its own and OBS never has to parse a stylesheet per frame.
 */
export const KEYFRAMES = `
@keyframes goof-enter {
  from { opacity: 0; transform: translateY(10px) scale(0.98); }
  to { opacity: 1; transform: none; }
}
@keyframes goof-exit {
  from { opacity: 1; }
  to { opacity: 0; }
}
`;

const MOTION: Record<MotionName, CSSProperties> = {
  enter: {
    animation: `goof-enter ${tokens.duration.base} ${tokens.ease.enter} both`,
  },
  exit: {
    animation: `goof-exit ${tokens.duration.fast} ${tokens.ease.exit} both`,
  },
  emphasis: {
    transition: `transform ${tokens.duration.fast} ${tokens.ease.standard}, box-shadow ${tokens.duration.base} ${tokens.ease.standard}, background-color ${tokens.duration.base} ${tokens.ease.standard}`,
  },
  // Transform and opacity only: animating `all` makes OBS encode a layout change per frame.
  settle: {
    transition: `transform ${tokens.duration.slow} ${tokens.ease.standard}, opacity ${tokens.duration.slow} ${tokens.ease.standard}`,
  },
};

export function motion(name: MotionName): CSSProperties {
  return MOTION[name];
}
