import { defineGoof } from "@goofs/goof-sdk";
import type { GoofContext, GoofEvent, JsonObject, JsonValue } from "@goofs/goof-sdk";

import { fromChat, fromCommandEvent, type Command } from "./commands";
import { encodeBatch, entityFor, sceneSpec, type BatchEntity } from "./scene";
import { hydrate } from "./state";
import type { State, Unit, UnitKind } from "./state";
import { ARENA_SIZE, EVENT_LOG_LIMIT, UNIT_LIMIT, clamp, countAlive, emptyCounts, tick } from "./units";

const SCENE_ID = "rps-battle-royale";
const ROUNDS_TO_WIN = 2;
const MIN_SPEED = 1;
const MAX_SPEED = 5;

/** The state of one run: the durable projection plus what the scene already shows. */
type Run = {
  ctx: GoofContext<State, JsonObject>;
  drawn: boolean;
  seq: number;
  entities: number[];
  signature: string;
};

function pushEvent(state: State, message: string): void {
  const events = state.events.slice();
  events.push(message.slice(0, 200));
  while (events.length > EVENT_LOG_LIMIT) events.shift();
  state.events = events;
}

function startMatch(state: State): void {
  state.phase = "live";
  state.round = 1;
  state.score = { rock: 0, paper: 0, scissors: 0 };
  state.counts = emptyCounts();
  state.alive = 0;
  state.winner = "";
  state.units = [];
  state.draws = 0;
  state.eliminations = 0;
  state.tick = 0;
  state.paused = false;
  pushEvent(state, "round 1 started");
}

function resetMatch(state: State): void {
  state.phase = "idle";
  state.round = 0;
  state.score = { rock: 0, paper: 0, scissors: 0 };
  state.counts = emptyCounts();
  state.alive = 0;
  state.winner = "";
  state.units = [];
  state.draws = 0;
  state.eliminations = 0;
  state.tick = 0;
  state.paused = false;
  state.events = [];
  pushEvent(state, "match reset");
}

function endRound(state: State, winner: UnitKind): void {
  state.phase = "round-over";
  state.score[winner] += 1;
  pushEvent(state, "round " + state.round + ": " + winner + " wins");
  if (state.score[winner] >= state.roundsToWin) {
    state.phase = "finished";
    state.winner = winner;
    pushEvent(state, winner + " wins the match");
  }
}

function recalc(state: State): void {
  state.counts = countAlive(state.units);
  state.alive = state.counts.rock + state.counts.paper + state.counts.scissors;
}

function applyCommand(run: Run, state: State, command: Command): boolean {
  if (command.kind === "unknown") return false;
  if (command.kind === "leave") {
    let left = false;
    const units: Unit[] = [];
    for (const unit of state.units) {
      if (unit.alive && unit.owner === command.user) left = true;
      else units.push(unit);
    }
    if (!left) return false;
    state.units = units;
    recalc(state);
    pushEvent(state, command.user + " left the arena");
    return true;
  }
  if (!state.joining) {
    pushEvent(state, "joining is closed");
    return true;
  }
  if (state.units.length >= UNIT_LIMIT) {
    pushEvent(state, "the roster is full");
    return true;
  }
  if (state.phase === "idle") startMatch(state);
  if (state.phase !== "live" && state.phase !== "round-over") return false;
  const entity = state.nextEntity;
  state.nextEntity = Math.min(100000, entity + 1);
  const x = command.x >= 0 ? command.x : run.ctx.random.int(ARENA_SIZE);
  const y = command.y >= 0 ? command.y : run.ctx.random.int(ARENA_SIZE);
  const unit: Unit = {
    id: ("u" + entity).slice(0, 64),
    owner: command.user.slice(0, 64),
    kind: command.unit,
    x: clamp(x, 0, ARENA_SIZE),
    y: clamp(y, 0, ARENA_SIZE),
    alive: true,
    kills: 0,
    entity,
  };
  state.units.push(unit);
  recalc(state);
  pushEvent(state, command.user + " joined as " + command.unit);
  return true;
}

function applyControl(state: State, id: string, value: JsonValue): boolean {
  const name = id.startsWith("action.") ? id.slice(7) : id;
  if (name === "start") {
    if (state.phase === "idle" || state.phase === "finished") startMatch(state);
    return true;
  }
  if (name === "pause") {
    state.paused = !state.paused;
    pushEvent(state, state.paused ? "paused" : "running");
    return true;
  }
  if (name === "reset") {
    resetMatch(state);
    return true;
  }
  if (name === "resume") {
    recalc(state);
    pushEvent(state, "recovered from the durable state");
    return true;
  }
  if (name === "faster") {
    state.speed = clamp(state.speed + 1, MIN_SPEED, MAX_SPEED);
    return true;
  }
  if (name === "slower") {
    state.speed = clamp(state.speed - 1, MIN_SPEED, MAX_SPEED);
    return true;
  }
  if (name === "speed") {
    const next = Number(value);
    if (!Number.isFinite(next)) return false;
    state.speed = clamp(Math.round(next), MIN_SPEED, MAX_SPEED);
    return true;
  }
  if (name === "joining") {
    state.joining = value === true;
    pushEvent(state, state.joining ? "joining is open" : "joining is closed");
    return true;
  }
  return false;
}

function signatureFor(state: State): string {
  let out = "";
  for (const unit of state.units) {
    if (!unit.alive) continue;
    out += unit.entity + ":" + Math.round(unit.x * 100) + ":" + Math.round(unit.y * 100) + ":" + unit.kind + ";";
  }
  return out;
}

/** Sends the arena to the scene: the spec once, then one compact batch per change. */
async function publishScene(run: Run, state: State): Promise<void> {
  if (state.phase === "idle" && !run.drawn) return;
  if (!run.drawn) {
    const spec = sceneSpec(SCENE_ID, String(state.nextEntity));
    await run.ctx.scene.draw({ sceneId: SCENE_ID, spec, generation: 1 });
    run.drawn = true;
  }
  const signature = signatureFor(state);
  const entities: BatchEntity[] = [];
  const living: number[] = [];
  for (const unit of state.units) {
    if (!unit.alive) continue;
    entities.push(entityFor(unit));
    living.push(unit.entity);
  }
  const removals: number[] = [];
  for (const id of run.entities) {
    if (living.indexOf(id) < 0) removals.push(id);
  }
  if (removals.length === 0 && signature === run.signature) return;
  if (entities.length === 0 && removals.length === 0) return;
  run.seq += 1;
  const bytes = encodeBatch(SCENE_ID, 1, run.seq, state.tick, entities, removals);
  await run.ctx.scene.batch(SCENE_ID, bytes);
  run.entities = living;
  run.signature = signature;
}

/** Advances the arena one step: move, strike, then judge the round. */
function advance(state: State): boolean {
  if (state.paused) return false;
  if (state.phase === "round-over") {
    state.round += 1;
    state.phase = "live";
    state.units = [];
    state.counts = emptyCounts();
    state.alive = 0;
    pushEvent(state, "round " + state.round + " started");
    return true;
  }
  if (state.phase !== "live") return false;
  state.tick += 1;
  const outcome = tick(state.units, state.speed);
  state.units = outcome.units.slice(0, UNIT_LIMIT);
  state.counts = outcome.counts;
  state.alive = outcome.counts.rock + outcome.counts.paper + outcome.counts.scissors;
  state.eliminations += outcome.eliminations;
  if (outcome.eliminations > 0) pushEvent(state, outcome.eliminations + " eliminated");
  if (outcome.roundWinner) endRound(state, outcome.roundWinner);
  else if (outcome.draw) {
    state.draws += 1;
    state.phase = "round-over";
    pushEvent(state, "round " + state.round + " ended in a draw");
  }
  return true;
}

function handle(run: Run, state: State, event: GoofEvent): boolean {
  if (event.type === "chat") {
    return applyCommand(run, state, fromChat(event.message.author, event.message.body));
  }
  if (event.type === "custom") {
    if (event.name !== "command") return false;
    return applyCommand(run, state, fromCommandEvent(event.payload ?? null));
  }
  if (event.type === "control") {
    return applyControl(state, event.id, event.value);
  }
  if (event.type === "tick" || event.type === "timer") {
    return advance(state);
  }
  return false;
}

export default defineGoof<State, JsonObject>({
  name: "rps-battle-royale",
  concurrency: 1,
  initialState: {
    phase: "idle",
    round: 0,
    roundsToWin: ROUNDS_TO_WIN,
    score: { rock: 0, paper: 0, scissors: 0 },
    counts: { rock: 0, paper: 0, scissors: 0 },
    alive: 0,
    winner: "",
    units: [],
    draws: 0,
    eliminations: 0,
    tick: 0,
    speed: 2,
    paused: false,
    joining: true,
    events: [],
    nextEntity: 1,
  },
  async run(ctx) {
    const run: Run = { ctx, drawn: false, seq: 0, entities: [], signature: "" };
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (!handle(run, state, event)) continue;
      await publishScene(run, state);
      await ctx.setState({ ...state });
    }
  },
});
