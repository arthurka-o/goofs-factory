export const scenarios = [
  {
    id: "subs-fill-the-goal",
    description: "Three subscriptions reach the goal, the tracker celebrates and resets the counter.",
    seed: 3,
    steps: [
      {
        atMs: 0,
        event: { type: "control", id: "goal", value: 3 },
        expect: [
          { path: "goal", equals: 3 },
          { path: "progress", equals: 0 },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "custom",
          name: "twitch.subscription",
          payload: { id: "e1", userName: "ana", amount: 1, atMs: 100 },
        },
        expect: [
          { path: "progress", equals: 1 },
          { path: "percent", equals: 33 },
          { path: "total", equals: 1 },
          { path: "supporters", equals: ["ana"] },
          { path: "events[0].kind", equals: "subscription" },
          { path: "events[0].amount", equals: 0 },
          { path: "events[0].user", equals: "ana" },
        ],
      },
      {
        atMs: 200,
        event: {
          type: "custom",
          name: "twitch.subscription",
          payload: { id: "e2", userName: "bo", amount: 1, atMs: 200 },
        },
        expect: [
          { path: "progress", equals: 2 },
          { path: "percent", equals: 67 },
          { path: "supporters", equals: ["ana", "bo"] },
        ],
      },
      {
        atMs: 300,
        event: {
          type: "custom",
          name: "twitch.resubscription",
          payload: { id: "e3", userName: "cy", amount: 1, atMs: 300 },
        },
        expect: [
          { path: "progress", equals: 0 },
          { path: "percent", equals: 0 },
          { path: "milestones", equals: 1 },
          { path: "celebration", equals: 1 },
          { path: "total", equals: 3 },
          { path: "last", equals: "cy resubscription" },
        ],
      },
    ],
  },
  {
    id: "cheers-raids-and-follows",
    description: "A cheer is worth a hundredth of its bits, a raid a hundredth of its viewers, the rest one point.",
    seed: 4,
    steps: [
      {
        atMs: 0,
        event: {
          type: "custom",
          name: "twitch.cheer",
          payload: { id: "c1", userName: "cheerer", amount: 500, atMs: 0 },
        },
        expect: [
          { path: "progress", equals: 5 },
          { path: "percent", equals: 50 },
          { path: "events[0].points", equals: 5 },
        ],
      },
      {
        atMs: 100,
        event: {
          type: "custom",
          name: "twitch.raid",
          payload: { id: "r1", userName: "raider", amount: 250, atMs: 100 },
        },
        expect: [
          { path: "progress", equals: 7 },
          { path: "percent", equals: 70 },
          { path: "events[1].kind", equals: "raid" },
        ],
      },
      {
        atMs: 200,
        event: {
          type: "custom",
          name: "twitch.follow",
          payload: { id: "f1", userName: "follower", amount: 0, atMs: 200 },
        },
        expect: [{ path: "progress", equals: 8 }],
      },
      {
        atMs: 300,
        event: {
          type: "custom",
          name: "twitch.gift",
          payload: { id: "g1", userName: "gifter", amount: 1, atMs: 300 },
        },
        expect: [
          { path: "progress", equals: 9 },
          { path: "percent", equals: 90 },
          { path: "events[3].kind", equals: "gift" },
        ],
      },
    ],
  },
  {
    id: "duplicate-events-count-once",
    description: "The same event id is counted once, and the reset control clears the tracker.",
    seed: 5,
    steps: [
      {
        atMs: 0,
        event: {
          type: "custom",
          name: "twitch.subscription",
          payload: { id: "e1", userName: "ana", amount: 1, atMs: 0 },
        },
        expect: [{ path: "progress", equals: 1 }],
      },
      {
        atMs: 100,
        event: {
          type: "custom",
          name: "twitch.subscription",
          payload: { id: "e1", userName: "ana", amount: 1, atMs: 100 },
        },
        expect: [
          { path: "progress", equals: 1 },
          { path: "total", equals: 1 },
          { path: "events[0].id", equals: "e1" },
          { path: "events[1]", exists: false },
        ],
      },
      {
        atMs: 200,
        event: { type: "control", id: "action.reset", value: true },
        expect: [
          { path: "progress", equals: 0 },
          { path: "percent", equals: 0 },
          { path: "milestones", equals: 0 },
          { path: "celebration", equals: 0 },
          { path: "total", equals: 0 },
          { path: "supporters", equals: [] },
          { path: "events", equals: [] },
          { path: "seen", equals: [] },
          { path: "goal", equals: 10 },
        ],
      },
    ],
  },
];
