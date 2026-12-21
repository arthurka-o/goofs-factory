export type State = {
  chatCount: number;
  command: string;
  remaining: number;
  countdownFired: number;
  oneShotFired: number;
  replaceFired: number;
  cancelFired: number;
  chainFired: number;
  staleFired: number;
  freshFired: number;
  invalidRejected: number;
  lastTimerId: string;
  lastTimerAt: number;
  obsScene: string;
};

export const stateContract = {
  id: "host-timers",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "chatCount",
      "command",
      "remaining",
      "countdownFired",
      "oneShotFired",
      "replaceFired",
      "cancelFired",
      "chainFired",
      "staleFired",
      "freshFired",
      "invalidRejected",
      "lastTimerId",
      "lastTimerAt",
      "obsScene",
    ],
    properties: {
      chatCount: { type: "integer", minimum: 0, maximum: 100000 },
      command: { type: "string", maxLength: 64 },
      remaining: { type: "integer", minimum: 0, maximum: 100 },
      countdownFired: { type: "integer", minimum: 0, maximum: 1000 },
      oneShotFired: { type: "integer", minimum: 0, maximum: 1000 },
      replaceFired: { type: "integer", minimum: 0, maximum: 1000 },
      cancelFired: { type: "integer", minimum: 0, maximum: 1000 },
      chainFired: { type: "integer", minimum: 0, maximum: 1000 },
      staleFired: { type: "integer", minimum: 0, maximum: 1000 },
      freshFired: { type: "integer", minimum: 0, maximum: 1000 },
      invalidRejected: { type: "integer", minimum: 0, maximum: 1000 },
      lastTimerId: { type: "string", maxLength: 64 },
      lastTimerAt: { type: "integer", minimum: 0, maximum: 4102444800000 },
      obsScene: { type: "string", maxLength: 64 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    chatCount: raw.chatCount ?? 0,
    command: raw.command ?? "",
    remaining: raw.remaining ?? 0,
    countdownFired: raw.countdownFired ?? 0,
    oneShotFired: raw.oneShotFired ?? 0,
    replaceFired: raw.replaceFired ?? 0,
    cancelFired: raw.cancelFired ?? 0,
    chainFired: raw.chainFired ?? 0,
    staleFired: raw.staleFired ?? 0,
    freshFired: raw.freshFired ?? 0,
    invalidRejected: raw.invalidRejected ?? 0,
    lastTimerId: raw.lastTimerId ?? "",
    lastTimerAt: raw.lastTimerAt ?? 0,
    obsScene: raw.obsScene ?? "",
  };
}
