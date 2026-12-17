import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isValidSceneMount, type SceneRect } from "@goofs/goof-sdk/scene";
import type { ConfettiProps, SceneCanvasProps, SpriteLayerProps } from "@goofs/goof-sdk/props";
import { clamp, seededRandom, styleVars } from "../utils.js";

/** Event the standalone preview harness listens on when no shell is present. */
export const SCENE_MOUNT_EVENT = "gf:scene-mount";

/** Sends a validated mount envelope to the shell that owns the privileged canvas. */
export function postSceneMount(message: {
  readonly tag: "scene.mount";
  readonly sceneId: string;
  readonly rect: SceneRect;
  readonly z: number;
  readonly fit: "contain" | "cover" | "stretch";
  readonly visible: boolean;
}): void {
  if (!isValidSceneMount(message)) return;
  if (typeof window === "undefined") return;
  if (window.parent && window.parent !== window) {
    window.parent.postMessage(message, "*");
  }
  window.dispatchEvent(new CustomEvent(SCENE_MOUNT_EVENT, { detail: message }));
}

/** Transparent placeholder for the privileged scene canvas. */
export function SceneCanvas({
  sceneId,
  fit = "contain",
  z = 0,
  visible = true,
  pointerEvents = false,
  children,
}: SceneCanvasProps): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<SceneRect | null>(null);
  const lastPosted = useRef<string>("");

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const publish = (): void => {
      const box = node.getBoundingClientRect();
      setRect({ x: box.left, y: box.top, width: box.width, height: box.height });
    };
    publish();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    window.addEventListener("scroll", publish, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", publish, true);
    };
  }, [sceneId]);

  useEffect(() => {
    if (!rect) return;
    const fingerprint = [rect.x, rect.y, rect.width, rect.height].join(",");
    if (fingerprint === lastPosted.current) return;
    lastPosted.current = fingerprint;
    postSceneMount({ tag: "scene.mount", sceneId, rect, z, fit, visible });
  }, [rect, sceneId, z, fit, visible]);

  return (
    <div
      className="gf-scene-canvas"
      ref={ref}
      data-fit={fit}
      data-visible={visible ? "1" : "0"}
      style={styleVars({
        "--gf-scene-z": String(z),
        "--gf-scene-pointer": pointerEvents ? "auto" : "none",
      })}
    >
      {children}
    </div>
  );
}

/** Declarative hint for a logic-simulated sprite batch. */
export function SpriteLayer({ sceneId, count = 0, atlas, blend = "normal", children }: SpriteLayerProps): ReactNode {
  return (
    <div
      className="gf-sprite-layer"
      data-blend={blend}
      style={styleVars({
        "--gf-sprite-count": String(count),
        "--gf-sprite-atlas": atlas ?? "",
      })}
      aria-hidden="true"
    >
      <span className="gf-sprite-scene-id" hidden>
        {sceneId}
      </span>
      {children}
    </div>
  );
}

interface Particle {
  readonly left: number;
  readonly delay: number;
  readonly duration: number;
  readonly size: number;
  readonly drift: number;
  readonly color: string;
}

const PARTICLE_COLORS = ["#3b5cf6", "#6bd586", "#f2cf76", "#f17471", "#a2bcff", "#7698fd"];

/** Pure visual recipe. It draws, it never decides an outcome. */
export function Confetti({ preset = "confetti", count = 500, seed = 1, intensity = 1, children }: ConfettiProps): ReactNode {
  const particles = useMemo<Particle[]>(() => {
    const random = seededRandom(seed);
    const total = Math.round(clamp(count, 0, 1000) * clamp(intensity, 0, 4));
    const rows: Particle[] = [];
    for (let index = 0; index < total; index += 1) {
      rows.push({
        left: random() * 100,
        delay: random() * 4,
        duration: 2.5 + random() * 3.5,
        size: 4 + random() * 6,
        drift: (random() - 0.5) * 240,
        color: PARTICLE_COLORS[Math.floor(random() * PARTICLE_COLORS.length)] ?? "#3b5cf6",
      });
    }
    return rows;
  }, [count, seed, intensity]);

  return (
    <div className="gf-confetti" data-preset={preset} aria-hidden="true">
      {particles.map((particle, index) => (
        <span
          className="gf-particle"
          key={index}
          style={styleVars({
            "--gf-particle-left": particle.left + "%",
            "--gf-particle-delay": particle.delay + "s",
            "--gf-particle-duration": particle.duration + "s",
            "--gf-particle-size": particle.size + "px",
            "--gf-particle-drift": particle.drift + "px",
            "--gf-particle-color": particle.color,
          })}
        />
      ))}
      {children}
    </div>
  );
}
