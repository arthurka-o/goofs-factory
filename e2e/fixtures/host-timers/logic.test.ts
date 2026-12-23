export const scenarios = [
  {
    id: "deadline-chain",
    description: "atMs-only steps cross each chained deadline in order without injecting timer or tick events.",
    steps: [
      { atMs: 1000, event: { type: "chat", message: { author: "sim", body: "chain" } } },
      { atMs: 5999, expect: [{ path: "chainFired", equals: 0 }] },
      {
        atMs: 6000,
        expect: [
          { path: "chainFired", equals: 1 },
          { path: "lastTimerId", equals: "chain-1" },
          { path: "lastTimerAt", equals: 6000 },
        ],
      },
      {
        atMs: 16000,
        expect: [
          { path: "chainFired", equals: 3 },
          { path: "lastTimerId", equals: "chain-3" },
          { path: "lastTimerAt", equals: 16000 },
        ],
      },
      { atMs: 20000, expect: [{ path: "chainFired", equals: 3 }] },
    ],
  },
  {
    id: "replacement",
    description: "Scheduling the same id twice leaves only the second deadline.",
    steps: [
      { atMs: 1000, event: { type: "chat", message: { author: "sim", body: "replace" } } },
      { atMs: 1149, expect: [{ path: "replaceFired", equals: 0 }] },
      {
        atMs: 1150,
        expect: [
          { path: "replaceFired", equals: 1 },
          { path: "lastTimerId", equals: "replace" },
          { path: "lastTimerAt", equals: 1150 },
        ],
      },
      { atMs: 1399, expect: [{ path: "replaceFired", equals: 1 }] },
      { atMs: 1400, expect: [{ path: "replaceFired", equals: 1 }] },
    ],
  },
  {
    id: "cancellation",
    description: "A cancelled timer never delivers its event.",
    steps: [
      { atMs: 1000, event: { type: "chat", message: { author: "sim", body: "cancel" } } },
      { atMs: 1199, expect: [{ path: "cancelFired", equals: 0 }] },
      { atMs: 1200, expect: [{ path: "cancelFired", equals: 0 }] },
      { atMs: 1500, expect: [{ path: "cancelFired", equals: 0 }] },
    ],
  },
  {
    id: "countdown-and-one-shot",
    description: "A self-rescheduling countdown fires three times while a one-shot fires once.",
    steps: [
      { atMs: 1000, event: { type: "chat", message: { author: "sim", body: "countdown" } } },
      { atMs: 1100, expect: [{ path: "countdownFired", equals: 1 }, { path: "remaining", equals: 2 }] },
      { atMs: 1200, expect: [{ path: "countdownFired", equals: 2 }, { path: "remaining", equals: 1 }] },
      { atMs: 1300, expect: [{ path: "countdownFired", equals: 3 }, { path: "remaining", equals: 0 }] },
      { atMs: 2000, event: { type: "chat", message: { author: "sim", body: "once" } } },
      { atMs: 2120, expect: [{ path: "oneShotFired", equals: 1 }] },
      { atMs: 3000, expect: [{ path: "oneShotFired", equals: 1 }, { path: "countdownFired", equals: 3 }] },
    ],
  },
  {
    id: "invalid-schedule",
    description: "A bad id, a zero delay and an over-limit delay are refused.",
    steps: [
      { atMs: 1000, event: { type: "chat", message: { author: "sim", body: "invalid" } } },
      { atMs: 2000, expect: [{ path: "invalidRejected", equals: 3 }] },
    ],
  },
];
