export const scenarios = [
  {
    id: "meter-follows-chat",
    description: "Chat commands move the meter, the trend and the highlight history.",
    seed: 5,
    steps: [
      {
        atMs: 0,
        event: {
          type: "chat",
          message: { id: "m1", author: "quietone", body: "!chaos +1" },
        },
        expect: [
          { path: "meter", equals: 1 },
          { path: "commands", equals: 1 },
          { path: "trend", equals: [1] },
          { path: "history[0].author", equals: "quietone" },
          { path: "history[0].delta", equals: 1 },
          { path: "history[0].highlight", equals: false },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "chat",
          message: { id: "m2", author: "loudone", body: "!hype" },
        },
        expect: [
          { path: "meter", equals: 11 },
          { path: "peak", equals: 11 },
          { path: "trend", equals: [1, 11] },
          { path: "history[1].highlight", equals: true },
          { path: "history[1].delta", equals: 10 },
        ],
      },
      {
        atMs: 200,
        event: {
          type: "chat",
          message: { id: "m3", author: "calmone", body: "!calm" },
        },
        expect: [
          { path: "meter", equals: 1 },
          { path: "peak", equals: 11 },
          { path: "total", equals: 21 },
          { path: "history[2].author", equals: "calmone" },
        ],
      },
      {
        atMs: 300,
        event: { type: "tick" },
        expect: [{ path: "trend", equals: [1, 11, 1, 1] }],
      },
    ],
  },
  {
    id: "threshold-alerts",
    description: "The meter crossing the threshold raises an alert every time it gets there.",
    seed: 6,
    steps: [
      {
        atMs: 0,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "chaos", user: "hypeone", args: { amount: 50 }, raw: "!chaos 50" },
        },
        expect: [
          { path: "meter", equals: 50 },
          { path: "alerts", equals: 0 },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "hype", user: "hypeone", args: {}, raw: "!hype" },
        },
        expect: [
          { path: "meter", equals: 60 },
          { path: "alerts", equals: 1 },
          { path: "peak", equals: 60 },
        ],
      },
      {
        atMs: 200,
        event: {
          type: "chat",
          message: { id: "m1", author: "calmone", body: "!calm" },
        },
        expect: [{ path: "meter", equals: 50 }],
      },
      {
        atMs: 300,
        event: {
          type: "chat",
          message: { id: "m2", author: "hypeone", body: "!hype" },
        },
        expect: [
          { path: "meter", equals: 60 },
          { path: "alerts", equals: 2 },
        ],
      },
    ],
  },
  {
    id: "reset-clears-the-room",
    description: "The reset control clears the meter, the trend and the history.",
    seed: 7,
    steps: [
      {
        atMs: 0,
        event: {
          type: "chat",
          message: { id: "m1", author: "loudone", body: "!hype" },
        },
        expect: [{ path: "meter", equals: 10 }],
      },
      {
        atMs: 100,
        event: { type: "control", id: "action.reset", value: true },
        expect: [
          { path: "meter", equals: 0 },
          { path: "peak", equals: 0 },
          { path: "alerts", equals: 0 },
          { path: "commands", equals: 0 },
          { path: "trend", equals: [] },
          { path: "history", equals: [] },
          { path: "last", equals: "" },
        ],
      },
      {
        atMs: 200,
        event: { type: "control", id: "threshold_down", value: true },
        expect: [{ path: "threshold", equals: 55 }],
      },
      {
        atMs: 300,
        event: { type: "control", id: "threshold_up", value: true },
        expect: [{ path: "threshold", equals: 60 }],
      },
    ],
  },
];
