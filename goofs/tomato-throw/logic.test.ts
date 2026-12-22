export const scenarios = [
  {
    id: "cooldown",
    description: "Type !tomato to throw tomatoes. Try again before and after the chat cooldown.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "throws", equals: 1 },
          { path: "blocked", equals: 0 },
          { path: "lastAuthor", equals: "Ana" },
          { path: "lastSource", equals: "chat" },
          { path: "lastCount", equals: 1 },
          { path: "cleared", equals: false },
          { path: "cooldowns[0].viewer", equals: "ana" },
          { path: "cooldowns[0].lastMs", equals: 0 },
        ],
      },
      {
        atMs: 1000,
        event: { type: "chat", message: { id: "m2", author: "ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "throws", equals: 1 },
          { path: "blocked", equals: 1 },
        ],
      },
      {
        atMs: 4999,
        event: { type: "chat", message: { id: "m3", author: "ANA", body: "/tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "blocked", equals: 2 },
        ],
      },
      {
        atMs: 5000,
        event: { type: "chat", message: { id: "m4", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "throws", equals: 2 },
          { path: "blocked", equals: 2 },
          { path: "cooldowns[0].viewer", equals: "ana" },
          { path: "cooldowns[0].lastMs", equals: 5000 },
        ],
      },
      {
        atMs: 9999,
        event: { type: "chat", message: { id: "m5", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "blocked", equals: 3 },
        ],
      },
      {
        atMs: 10000,
        event: { type: "chat", message: { id: "m6", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 3 },
          { path: "throws", equals: 3 },
          { path: "blocked", equals: 3 },
        ],
      },
    ],
  },
  {
    id: "multiple-viewers",
    description: "Each viewer keeps an independent chat cooldown, typed commands work, and manual throw and clear controls drive the overlay.",
    seed: 2,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "Bo", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "throws", equals: 2 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 200,
        event: { type: "chat", message: { id: "m3", author: "Bo", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "blocked", equals: 1 },
        ],
      },
      {
        atMs: 300,
        event: { type: "chat", message: { id: "m4", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "blocked", equals: 2 },
        ],
      },
      {
        atMs: 400,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "tomato", user: "Cy", args: {}, raw: "!tomato" },
        },
        expect: [
          { path: "hits", equals: 3 },
          { path: "throws", equals: 3 },
          { path: "blocked", equals: 2 },
          { path: "lastAuthor", equals: "Cy" },
          { path: "lastSource", equals: "chat" },
        ],
      },
      {
        atMs: 5000,
        event: { type: "chat", message: { id: "m5", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 4 },
          { path: "throws", equals: 4 },
          { path: "blocked", equals: 2 },
        ],
      },
      {
        atMs: 5100,
        event: { type: "control", id: "action.throw", value: true },
        expect: [
          { path: "hits", equals: 5 },
          { path: "splats", equals: 5 },
          { path: "throws", equals: 5 },
          { path: "lastAuthor", equals: "streamer" },
          { path: "lastSource", equals: "manual" },
          { path: "lastCount", equals: 1 },
          { path: "cleared", equals: false },
        ],
      },
      {
        atMs: 5200,
        event: { type: "control", id: "action.clear", value: true },
        expect: [
          { path: "hits", equals: 5 },
          { path: "throws", equals: 5 },
          { path: "cleared", equals: true },
          { path: "splats", equals: 0 },
        ],
      },
      {
        atMs: 5300,
        event: { type: "control", id: "throw", value: true },
        expect: [
          { path: "hits", equals: 6 },
          { path: "splats", equals: 1 },
          { path: "throws", equals: 6 },
          { path: "cleared", equals: false },
          { path: "lastSource", equals: "manual" },
        ],
      },
    ],
  },
  {
    id: "tomato-barrage-reward",
    description: "A Tomato Barrage redemption adds three tomatoes, bypasses the chat cooldown, and other rewards are ignored.",
    seed: 3,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "rewards", equals: 0 },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "custom",
          name: "twitch.redemption",
          payload: { id: "r1", kind: "redemption", userName: "Ana", reward: "Tomato Barrage" },
        },
        expect: [
          { path: "hits", equals: 4 },
          { path: "throws", equals: 2 },
          { path: "rewards", equals: 1 },
          { path: "blocked", equals: 0 },
          { path: "lastAuthor", equals: "Ana" },
          { path: "lastSource", equals: "reward" },
          { path: "lastCount", equals: 3 },
          { path: "cleared", equals: false },
          { path: "recent[1].source", equals: "reward" },
          { path: "recent[1].count", equals: 3 },
        ],
      },
      {
        atMs: 200,
        event: {
          type: "custom",
          name: "twitch.redemption",
          payload: { id: "r2", kind: "redemption", userName: "Bo", reward: "Hydrate" },
        },
        expect: [
          { path: "hits", equals: 4 },
          { path: "throws", equals: 2 },
          { path: "rewards", equals: 1 },
        ],
      },
      {
        atMs: 300,
        event: {
          type: "custom",
          name: "twitch.redemption",
          payload: { id: "r3", kind: "redemption", userName: "Bo", reward: "tomato barrage" },
        },
        expect: [
          { path: "hits", equals: 7 },
          { path: "throws", equals: 3 },
          { path: "rewards", equals: 2 },
          { path: "blocked", equals: 0 },
          { path: "lastAuthor", equals: "Bo" },
          { path: "lastSource", equals: "reward" },
          { path: "lastCount", equals: 3 },
        ],
      },
    ],
  },
  {
    id: "duplicate-events-once",
    description: "A chat line and its parsed command count once, and repeated event ids are ignored.",
    seed: 4,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 1000,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 6000,
        event: { type: "chat", message: { id: "m2", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 2 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 6000,
        event: {
          type: "custom",
          name: "command",
          payload: { name: "tomato", user: "Ana", args: {}, raw: "!tomato" },
        },
        expect: [
          { path: "hits", equals: 2 },
          { path: "blocked", equals: 0 },
        ],
      },
      {
        atMs: 6100,
        event: {
          type: "custom",
          name: "twitch.redemption",
          payload: { id: "r1", kind: "redemption", userName: "Bo", reward: "Tomato Barrage" },
        },
        expect: [
          { path: "hits", equals: 5 },
          { path: "rewards", equals: 1 },
        ],
      },
      {
        atMs: 6200,
        event: {
          type: "custom",
          name: "twitch.redemption",
          payload: { id: "r1", kind: "redemption", userName: "Bo", reward: "Tomato Barrage" },
        },
        expect: [
          { path: "hits", equals: 5 },
          { path: "rewards", equals: 1 },
        ],
      },
    ],
  },
  {
    id: "cheer-disabled-by-default",
    description: "Cheers stay off until enabled, while the chat command still works.",
    seed: 5,
    steps: [
      {
        atMs: 0,
        event: {
          type: "custom",
          name: "twitch.cheer",
          payload: { id: "c1", userName: "Bo", amount: 500 },
        },
        expect: [
          { path: "hits", equals: 0 },
          { path: "throws", equals: 0 },
          { path: "lastSource", equals: "" },
        ],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m1", author: "Ana", body: "!tomato" } },
        expect: [
          { path: "hits", equals: 1 },
          { path: "throws", equals: 1 },
          { path: "lastSource", equals: "chat" },
        ],
      },
    ],
  },
];
