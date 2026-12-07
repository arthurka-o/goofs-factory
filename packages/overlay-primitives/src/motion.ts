import type { CSSProperties } from "react";
import { tokens } from "./tokens";

/** Views trigger transitions by name; they must not hand-roll animation or define their own keyframes. */
export type MotionName = "enter" | "exit" | "emphasis" | "settle";

const MOTION: Record<MotionName, CSSProperties> = {
  enter: {
    transition: `opacity ${tokens.duration.base} ${tokens.ease.enter}, transform ${tokens.duration.base} ${tokens.ease.enter}`,
  },
  exit: {
    transition: `opacity ${tokens.duration.fast} ${tokens.ease.exit}, transform ${tokens.duration.fast} ${tokens.ease.exit}`,
  },
  emphasis: {
    transition: `transform ${tokens.duration.fast} ${tokens.ease.standard}, box-shadow ${tokens.duration.base} ${tokens.ease.standard}, background-color ${tokens.duration.base} ${tokens.ease.standard}`,
  },
  settle: {
    transition: `all ${tokens.duration.slow} ${tokens.ease.standard}`,
  },
};

export function motion(name: MotionName): CSSProperties {
  return MOTION[name];
}
