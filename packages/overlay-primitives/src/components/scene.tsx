import { useContext, useEffectEvent, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { isValidSceneMount, type SceneMountMessage } from "@goofs/goof-sdk/scene";
import type { ConfettiProps, SceneCanvasProps, SpriteLayerProps } from "@goofs/goof-sdk/props";
import { clamp, seededRandom, styleVars } from "../utils.js";
import { StageScale } from "./stage-scale.js";

/** Event the standalone preview harness listens on when no shell is present. */
export const SCENE_MOUNT_EVENT = "gf:scene-mount";

/** Sends a validated mount envelope to the shell that owns the privileged canvas. */
export function postSceneMount(message: SceneMountMessage): void {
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
  const scale = useContext(StageScale);
  const lastPosted = useRef<SceneMountMessage | null>(null);

  const publish = useEffectEvent(() => {
    const node = ref.current;
    if (!node) return;
    // Measure after Stage commits its transform. The renderer applies DPR to these CSS pixels.
    const { left: x, top: y, width, height } = node.getBoundingClientRect();
    const shown = visible && scale > 0 && width > 0 && height > 0;
    const last = lastPosted.current;
    if (
      last && last.sceneId === sceneId && last.z === z && last.fit === fit && last.visible === shown &&
      last.rect.x === x && last.rect.y === y && last.rect.width === width && last.rect.height === height
    ) return;
    const rect = { x, y, width, height };
    const mount: SceneMountMessage = { tag: "scene.mount", sceneId, rect, z, fit, visible: shown };
    lastPosted.current = mount;
    postSceneMount(mount);
  });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(node);
    window.addEventListener("scroll", publish, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", publish, true);
      const last = lastPosted.current;
      if (last?.visible) postSceneMount({ ...last, visible: false });
      lastPosted.current = null;
    };
  }, [sceneId]);

  useLayoutEffect(() => {
    publish();
  }, [scale, sceneId, z, fit, visible]);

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
