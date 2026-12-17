export const scenarios = [
  {
    id: "battle-outcome",
    description: "Paper beats rock, the round ends on the survivor and the match score follows.",
    seed: 11,
    steps: [
      {
        atMs: 0,
        event: {
          type: "chat",
          message: { id: "m1", author: "rocky", body: "!join rock 50 50" },
        },
        expect: [
          { path: "phase", equals: "live" },
          { path: "round", equals: 1 },
          { path: "units[0].kind", equals: "rock" },
          { path: "units[0].owner", equals: "rocky" },
          { path: "counts.rock", equals: 1 },
          { path: "alive", equals: 1 },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "chat",
          message: { id: "m2", author: "papery", body: "!join paper 60 50" },
        },
        expect: [
          { path: "units[1].kind", equals: "paper" },
          { path: "counts.paper", equals: 1 },
          { path: "alive", equals: 2 },
        ],
      },
      { atMs: 200, event: { type: "tick" } },
      { atMs: 300, event: { type: "tick" } },
      {
        atMs: 400,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "round-over" },
          { path: "score.paper", equals: 1 },
          { path: "counts.paper", equals: 1 },
          { path: "counts.rock", equals: 0 },
          { path: "eliminations", equals: 1 },
          { path: "draws", equals: 0 },
          { path: "winner", equals: "" },
        ],
      },
      {
        atMs: 500,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "live" },
          { path: "round", equals: 2 },
          { path: "units", equals: [] },
          { path: "alive", equals: 0 },
        ],
      },
      {
        atMs: 600,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "join", user: "papery", args: { kind: "paper", x: 40, y: 40 } },
        },
        expect: [{ path: "units[0].owner", equals: "papery" }],
      },
      {
        atMs: 700,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "join", user: "rocky", args: { kind: "rock", x: 48, y: 40 } },
        },
        expect: [{ path: "alive", equals: 2 }],
      },
      { atMs: 800, event: { type: "tick" } },
      { atMs: 900, event: { type: "tick" } },
      {
        atMs: 1000,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "finished" },
          { path: "winner", equals: "paper" },
          { path: "score.paper", equals: 2 },
          { path: "round", equals: 2 },
          { path: "eliminations", equals: 2 },
        ],
      },
    ],
  },
  {
    id: "round-draw",
    description: "Rock, paper and scissors strike in the same step and nobody is left standing.",
    seed: 23,
    steps: [
      {
        atMs: 0,
        event: {
          type: "chat",
          message: { id: "m1", author: "rocky", body: "!join rock 50 50" },
        },
      },
      {
        atMs: 100,
        event: {
          type: "chat",
          message: { id: "m2", author: "sharpy", body: "!join scissors 52 50" },
        },
      },
      {
        atMs: 200,
        event: {
          type: "chat",
          message: { id: "m3", author: "papery", body: "!join paper 50 52" },
        },
        expect: [{ path: "alive", equals: 3 }],
      },
      {
        atMs: 300,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "round-over" },
          { path: "draws", equals: 1 },
          { path: "eliminations", equals: 3 },
          { path: "alive", equals: 0 },
          { path: "score.rock", equals: 0 },
          { path: "score.paper", equals: 0 },
          { path: "score.scissors", equals: 0 },
        ],
      },
    ],
  },
  {
    id: "recover-from-durable-state",
    description: "The match is rebuilt from the durable state and the fight carries on.",
    seed: 31,
    steps: [
      {
        atMs: 0,
        event: {
          type: "chat",
          message: { id: "m1", author: "rocky", body: "!join rock 50 50" },
        },
      },
      {
        atMs: 100,
        event: {
          type: "chat",
          message: { id: "m2", author: "papery", body: "!join paper 58 50" },
        },
        expect: [{ path: "alive", equals: 2 }],
      },
      { atMs: 200, event: { type: "tick" } },
      {
        atMs: 300,
        event: { type: "control", id: "resume", value: true },
        expect: [
          { path: "phase", equals: "live" },
          { path: "tick", equals: 1 },
          { path: "alive", equals: 2 },
          { path: "units[0].alive", equals: true },
          { path: "units[1].alive", equals: true },
          { path: "units[0].kind", equals: "rock" },
          { path: "units[1].kind", equals: "paper" },
        ],
      },
      {
        atMs: 400,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "round-over" },
          { path: "eliminations", equals: 1 },
          { path: "score.paper", equals: 1 },
          { path: "alive", equals: 1 },
        ],
      },
      {
        atMs: 500,
        event: { type: "tick" },
        expect: [
          { path: "phase", equals: "live" },
          { path: "round", equals: 2 },
          { path: "units", equals: [] },
        ],
      },
    ],
  },
];
