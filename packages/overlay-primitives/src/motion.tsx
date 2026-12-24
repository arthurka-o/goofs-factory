import { useLayoutEffect, useRef, useState } from "react";
import type { MotionFrame, MotionProps } from "@goofs/goof-sdk/props";

const finite = (n = 0, fallback = 0) => Number.isFinite(n) ? n : fallback;

function pose({ x, y, rotate, scale = 1, opacity = 1 }: MotionFrame) {
  return {
    transform: `translate(${finite(x)}px, ${finite(y)}px) rotate(${finite(rotate)}deg) scale(${finite(scale, 1)})`,
    opacity: String(Math.max(0, Math.min(1, finite(opacity, 1)))),
  };
}

// Sample the unit step response (mass 1, stiffness 100, damping 10) once for native interpolation.
const spring = "linear(" + Array.from({ length: 61 }, (_, i) => {
  const t = i / 60;
  const w = Math.sqrt(75);
  return i === 60 ? 1 : (1 - Math.exp(-5 * t) * (Math.cos(w * t) + 5 / w * Math.sin(w * t))).toFixed(4);
}).join(",") + ")";

const curves = {
  out: "cubic-bezier(0.23, 1, 0.32, 1)",
  inOut: "cubic-bezier(0.77, 0, 0.175, 1)",
  linear: "linear",
  spring,
};

export function Motion({
  show = true, trigger, frames, exit, shake = 0, delayMs, staggerMs, index,
  easing = "out", durationMs = easing === "spring" ? 500 : 200, loop = false, children,
}: MotionProps) {
  const node = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(show);
  const content = useRef(children);
  const interrupted = useRef<{ show: boolean; pose: ReturnType<typeof pose>; translate: string } | null>(null);
  const mounted = show || present;

  useLayoutEffect(() => {
    if (show || !mounted) content.current = children;
  });

  // Sample the choreography on each cue. Inline arrays and unrelated state updates keep playing.
  useLayoutEffect(() => {
    const el = node.current;
    const previous = interrupted.current;
    interrupted.current = null;
    if (!el) return;
    if (show) setPresent(true);
    const resume = previous && previous.show !== show ? previous : null;
    const sequence = frames?.length ? frames.map(pose) : shake ? [] : [pose({ opacity: 0 }), pose({})];
    if (sequence.length === 1) sequence.unshift(pose({}));
    const target = sequence.at(-1) ?? pose({});
    const duration = Math.max(0, finite(durationMs));
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const animations: Animation[] = [];
    function stop() {
      for (const animation of animations.splice(0)) {
        animation.onfinish = null;
        animation.cancel();
      }
    }
    const play = (from: typeof resume) => {
      stop();
      if (show) Object.assign(el.style, target);
      if (media.matches || !duration || !el.animate) {
        if (!show) setPresent(false);
        return;
      }
      const timing: KeyframeAnimationOptions = {
        duration,
        delay: show && !resume ? Math.max(0, finite(delayMs) + finite(index) * finite(staggerMs)) : 0,
        iterations: show && loop && !from ? Infinity : 1,
        fill: "both",
      };
      if ((show && finite(shake)) || (from && from.translate !== "none")) {
        const offsets = show ? [0, -1, 1, -0.5, 0.5, 0] : [0, 0];
        const steps = offsets.map(n => ({ translate: `${n * finite(shake)}px` }));
        if (from) steps[0] = { translate: from.translate };
        animations.push(el.animate(steps, timing));
      }
      const start = from?.pose ?? { transform: el.style.transform, opacity: el.style.opacity };
      const steps = show ? [...sequence] : [start, pose(exit ?? { opacity: 0 })];
      if (show && from) {
        if (steps.length) steps[0] = start;
        else steps.push(start, target);
      }
      if (steps.length) {
        const curve = curves[easing] ?? curves.out;
        animations.push(el.animate(steps.map(frame => ({ ...frame, easing: curve })), timing));
      }
      const last = animations.at(-1);
      if (last) last.onfinish = () => {
        if (!show) setPresent(false);
        else if (from && loop) play(null);
        else stop();
      };
    };
    const preferenceChanged = () => {
      if (media.matches || loop) play(null);
    };
    play(resume);
    media.addEventListener("change", preferenceChanged);
    return () => {
      media.removeEventListener("change", preferenceChanged);
      if (animations.length) {
        const { transform, opacity, translate } = getComputedStyle(el);
        interrupted.current = { show, pose: { transform, opacity }, translate };
      }
      stop();
    };
  }, [mounted, show, show ? trigger : null, show && loop]);

  return mounted ? <div ref={node}>{show ? children : content.current}</div> : null;
}
