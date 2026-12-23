import type { TeamCounts, Unit, UnitKind } from "./state";

/** The arena is a hundred by hundred cells; the scene encoder scales it to the canvas. */
export const ARENA_SIZE = 100;
export const CONTACT_RANGE = 3;
export const MOVE_SPEED = 1.5;
export const UNIT_LIMIT = 48;
export const EVENT_LOG_LIMIT = 12;

/** The kind this kind defeats: rock beats scissors, scissors beat paper, paper beats rock. */
export function beats(kind: UnitKind): UnitKind {
  if (kind === "rock") return "scissors";
  if (kind === "paper") return "rock";
  return "paper";
}

export function emptyCounts(): TeamCounts {
  return { rock: 0, paper: 0, scissors: 0 };
}

export function countAlive(units: readonly Unit[]): TeamCounts {
  const counts = emptyCounts();
  for (const unit of units) {
    if (unit.alive) counts[unit.kind] += 1;
  }
  return counts;
}

export function clamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

function distance(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

/** The nearest living unit of the kind this unit defeats. */
export function nearestTarget(unit: Unit, units: readonly Unit[]): Unit | undefined {
  const wanted = beats(unit.kind);
  let best: Unit | undefined;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const other of units) {
    if (!other.alive || other.id === unit.id || other.kind !== wanted) continue;
    const gap = distance(unit.x, unit.y, other.x, other.y);
    if (gap < bestGap) {
      best = other;
      bestGap = gap;
    }
  }
  return best;
}

export type TickOutcome = {
  units: Unit[];
  counts: TeamCounts;
  eliminations: number;
  roundWinner: UnitKind | "";
  draw: boolean;
};

/** Advances the arena one step: everyone walks to its target, then every strike lands at once. */
export function tick(units: readonly Unit[], speed: number): TickOutcome {
  const next: Unit[] = [];
  for (const unit of units) next.push({ ...unit });
  const step = MOVE_SPEED * clamp(speed, 1, 5);
  for (const unit of next) {
    if (!unit.alive) continue;
    const target = nearestTarget(unit, next);
    if (!target) continue;
    const gap = distance(unit.x, unit.y, target.x, target.y);
    if (gap <= CONTACT_RANGE) continue;
    const ratio = step / gap;
    unit.x = clamp(unit.x + (target.x - unit.x) * ratio, 0, ARENA_SIZE);
    unit.y = clamp(unit.y + (target.y - unit.y) * ratio, 0, ARENA_SIZE);
  }
  const doomed = new Map<string, string>();
  for (const unit of next) {
    if (!unit.alive) continue;
    const target = nearestTarget(unit, next);
    if (!target) continue;
    if (distance(unit.x, unit.y, target.x, target.y) > CONTACT_RANGE) continue;
    if (!doomed.has(target.id)) doomed.set(target.id, unit.id);
  }
  let eliminations = 0;
  for (const unit of next) {
    if (!unit.alive || !doomed.has(unit.id)) continue;
    unit.alive = false;
    eliminations += 1;
    const killerId = doomed.get(unit.id);
    for (const killer of next) {
      if (killer.id === killerId) killer.kills += 1;
    }
  }
  const counts = countAlive(next);
  const aliveKinds =
    (counts.rock > 0 ? 1 : 0) + (counts.paper > 0 ? 1 : 0) + (counts.scissors > 0 ? 1 : 0);
  const joined = next.length;
  const draw = joined >= 2 && aliveKinds === 0;
  const roundWinner: UnitKind | "" =
    joined >= 2 && aliveKinds === 1
      ? counts.rock > 0
        ? "rock"
        : counts.paper > 0
          ? "paper"
          : "scissors"
      : "";
  return { units: next, counts, eliminations, roundWinner, draw };
}
