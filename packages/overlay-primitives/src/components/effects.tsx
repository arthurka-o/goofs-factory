import { useLayoutEffect, useRef } from "react";
import type { ParticlesProps } from "@goofs/goof-sdk/props";
import { useTheme } from "../hooks.js";
import { clamp, seededRandom } from "../utils.js";

const hz = 60;
let active = 0;

function silhouette(shape: ParticlesProps["shape"]) {
  const path = new Path2D();
  if (shape === "square") path.rect(-1, -1, 2, 2);
  else if (shape === "spark") {
    path.moveTo(-2, 0);
    path.lineTo(0, -0.36);
    path.lineTo(1, 0);
    path.lineTo(0, 0.36);
    path.closePath();
  } else if (Array.isArray(shape) && shape.length >= 3) {
    for (const point of shape.slice(0, 16)) {
      path.lineTo(clamp(point?.[0], -1, 1), clamp(point?.[1], -1, 1));
    }
    path.closePath();
  } else path.arc(0, 0, 1, 0, Math.PI * 2);
  return path;
}

export function Particles(props: ParticlesProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || props.trigger === false || active >= 8) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const count = Math.floor(clamp(props.count ?? 64, 0, 256));
    if (motion.matches || !count || !width || !height) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const random = seededRandom(props.seed ?? 1);
    const duration = clamp(props.durationMs ?? 1200, 34, 5000);
    const trail = Math.floor(clamp(props.trail ?? 0, 0, 12));
    const speed = clamp(props.speed ?? 420, 0, 3000);
    const gravity = clamp(props.gravity ?? 360, -5000, 5000);
    const bounce = clamp(props.bounce ?? 0, 0, 1);
    const ax = clamp(props.attract?.x ?? 0.5, 0, 1) * width;
    const ay = clamp(props.attract?.y ?? 0.5, 0, 1) * height;
    const strength = clamp(props.attract?.strength ?? 0, -5000, 5000);
    const path = silhouette(props.shape);
    const palette = props.colors?.slice(0, 16).map(color =>
      typeof color === "string" && color.length <= 9 && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)
        ? color : theme.color[color as keyof typeof theme.color],
    );
    const dots = Array.from({ length: count }, () => {
      const angle = (clamp(props.angle ?? -90, -360, 360) + (random() - 0.5) * clamp(props.spread ?? 360, 0, 360)) * Math.PI / 180;
      const velocity = speed * (0.35 + random() * 0.65);
      const r = clamp(props.size ?? 5, 1, Math.min(48, width / 2, height / 2)) * (0.55 + random() * 0.45);
      return {
        x: clamp(props.x ?? 0.5, 0, 1) * width, y: clamp(props.y ?? 0.5, 0, 1) * height,
        vx: velocity * Math.cos(angle), vy: velocity * Math.sin(angle), r,
        color: palette?.[Math.floor(random() * palette.length)] ?? theme.color.accentText,
        history: new Float32Array(trail * 2),
      };
    });

    let step = 0;
    function advance() {
      for (const p of dots) {
        if (trail) {
          const i = (step % trail) * 2;
          p.history[i] = p.x;
          p.history[i + 1] = p.y;
        }
        if (strength) {
          const dx = ax - p.x;
          const dy = ay - p.y;
          const pull = strength / (hz * Math.max(1, Math.hypot(dx, dy)));
          p.vx += dx * pull;
          p.vy += dy * pull;
        }
        p.vy += gravity / hz;
        p.x += p.vx / hz;
        p.y += p.vy / hz;
        if (props.bounce === undefined) continue;
        if (p.x < p.r || p.x > width - p.r) {
          p.x = clamp(p.x, p.r, width - p.r);
          p.vx *= -bounce;
        }
        if (p.y < p.r || p.y > height - p.r) {
          p.y = clamp(p.y, p.r, height - p.r);
          p.vy *= -bounce;
        }
      }
      step++;
    }

    active++;
    const scale = Math.min(1, 1920 / width, 1080 / height);
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    let frame = 0;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      active--;
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", stop);
      canvas.width = canvas.height = 0;
    };
    const start = performance.now();
    const draw = (now: number) => {
      const elapsed = now - start;
      if (elapsed >= duration) return stop();
      frame = requestAnimationFrame(draw);
      const target = Math.floor(elapsed * hz / 1000);
      if (target <= step) return;
      while (step < target) advance();
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const alpha = Math.min(1, (1 - elapsed / duration) * 3);
      for (const p of dots) {
        if (trail) {
          ctx.globalAlpha = alpha * 0.45;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = p.r * 0.8;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          for (let j = 1; j <= Math.min(step, trail); j++) {
            const i = ((step - j) % trail) * 2;
            ctx.lineTo(p.history[i]!, p.history[i + 1]!);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.save();
        ctx.translate(p.x, p.y);
        if (props.shape === "spark") ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.scale(p.r, p.r);
        ctx.fill(path);
        ctx.restore();
      }
    };
    motion.addEventListener("change", stop);
    frame = requestAnimationFrame(draw);
    return stop;
  }, [props.trigger]);

  return <canvas ref={ref} aria-hidden="true" width={0} height={0}
    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />;
}
