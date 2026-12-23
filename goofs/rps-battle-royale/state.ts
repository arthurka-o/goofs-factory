export type UnitKind = "rock" | "paper" | "scissors";

export type TeamCounts = {
  rock: number;
  paper: number;
  scissors: number;
};

export type Unit = {
  id: string;
  owner: string;
  kind: UnitKind;
  x: number;
  y: number;
  alive: boolean;
  kills: number;
  entity: number;
};

export type Phase = "idle" | "live" | "round-over" | "finished";

export type State = {
  phase: Phase;
  round: number;
  roundsToWin: number;
  score: TeamCounts;
  counts: TeamCounts;
  alive: number;
  winner: UnitKind | "";
  units: Unit[];
  draws: number;
  eliminations: number;
  tick: number;
  speed: number;
  paused: boolean;
  joining: boolean;
  events: string[];
  nextEntity: number;
};

const teamCounts = {
  type: "object",
  additionalProperties: false,
  required: ["rock", "paper", "scissors"],
  properties: {
    rock: { type: "integer", minimum: 0, maximum: 999 },
    paper: { type: "integer", minimum: 0, maximum: 999 },
    scissors: { type: "integer", minimum: 0, maximum: 999 },
  },
};

const unit = {
  type: "object",
  additionalProperties: false,
  required: ["id", "owner", "kind", "x", "y", "alive", "kills", "entity"],
  properties: {
    id: { type: "string", maxLength: 64 },
    owner: { type: "string", maxLength: 64 },
    kind: { type: "string", enum: ["rock", "paper", "scissors"] },
    x: { type: "number", minimum: 0, maximum: 100 },
    y: { type: "number", minimum: 0, maximum: 100 },
    alive: { type: "boolean" },
    kills: { type: "integer", minimum: 0, maximum: 999 },
    entity: { type: "integer", minimum: 0, maximum: 100000 },
  },
};

export const stateContract = {
  id: "rps-battle-royale",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "phase",
      "round",
      "roundsToWin",
      "score",
      "counts",
      "alive",
      "winner",
      "units",
      "draws",
      "eliminations",
      "tick",
      "speed",
      "paused",
      "joining",
      "events",
      "nextEntity",
    ],
    properties: {
      phase: { type: "string", enum: ["idle", "live", "round-over", "finished"] },
      round: { type: "integer", minimum: 0, maximum: 999 },
      roundsToWin: { type: "integer", minimum: 1, maximum: 99 },
      score: teamCounts,
      counts: teamCounts,
      alive: { type: "integer", minimum: 0, maximum: 999 },
      winner: { type: "string", enum: ["", "rock", "paper", "scissors"] },
      units: { type: "array", items: unit },
      draws: { type: "integer", minimum: 0, maximum: 9999 },
      eliminations: { type: "integer", minimum: 0, maximum: 99999 },
      tick: { type: "integer", minimum: 0, maximum: 1000000 },
      speed: { type: "integer", minimum: 1, maximum: 5 },
      paused: { type: "boolean" },
      joining: { type: "boolean" },
      events: { type: "array", items: { type: "string", maxLength: 200 } },
      nextEntity: { type: "integer", minimum: 0, maximum: 100000 },
    },
  },
};

/** Rebuilds the state of a running match from the durable projection. */
export function hydrate(raw: Partial<State>): State {
  const counts = raw.counts ?? { rock: 0, paper: 0, scissors: 0 };
  const score = raw.score ?? { rock: 0, paper: 0, scissors: 0 };
  return {
    phase: raw.phase ?? "idle",
    round: raw.round ?? 0,
    roundsToWin: raw.roundsToWin ?? 2,
    score: { rock: score.rock ?? 0, paper: score.paper ?? 0, scissors: score.scissors ?? 0 },
    counts: { rock: counts.rock ?? 0, paper: counts.paper ?? 0, scissors: counts.scissors ?? 0 },
    alive: raw.alive ?? 0,
    winner: raw.winner ?? "",
    units: raw.units ?? [],
    draws: raw.draws ?? 0,
    eliminations: raw.eliminations ?? 0,
    tick: raw.tick ?? 0,
    speed: raw.speed ?? 2,
    paused: raw.paused ?? false,
    joining: raw.joining ?? true,
    events: raw.events ?? [],
    nextEntity: raw.nextEntity ?? 1,
  };
}
