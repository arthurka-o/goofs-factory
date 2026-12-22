import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual } from "../lib/util.mjs";

const GOOF_ID = "trigger-contract";
const AUDIENCES = [
  "Everyone", "Subscribers", "VIPs", "Moderators",
  "Subscribers or VIPs", "Subscribers or Moderators", "VIPs or Moderators",
  "Subscribers or VIPs or Moderators", "Nobody",
];

function controlsSource(controls, actions) {
  return `export const controls = ${JSON.stringify(controls)};\nexport const actions = ${JSON.stringify(actions)};\n`;
}

function expectFields(actual, expected, label) {
  assert(actual && typeof actual === "object", label + " is present");
  for (const [key, value] of Object.entries(expected)) {
    assertEqual(actual[key], value, label + " " + key);
  }
}

function expectAbsent(actual, keys, label) {
  for (const key of keys) {
    assert(!Object.hasOwn(actual, key), label + " omits " + key);
  }
}

export default async function run() {
  const d = await startDesktop();
  try {
    const dir = join(d.profile, "workspace", "goofs", GOOF_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "goof.json"), JSON.stringify({
      goofApi: 1,
      id: GOOF_ID,
      name: "Trigger Contract",
      description: "Validates editable action trigger expansion.",
      version: "1.0.0",
      author: "E2E",
      license: "MIT",
      entry: "logic.ts",
      state: "state.ts",
      controls: "controls.ts",
      view: "view.tsx",
      permissions: [],
      integrations: [],
    }));
    writeFileSync(join(dir, "state.ts"), `export type State = { count: number };
export const stateContract = {
  id: "${GOOF_ID}",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["count"],
    properties: { count: { type: "integer", minimum: 0, maximum: 1000000 } },
  },
};
`);
    writeFileSync(join(dir, "view.tsx"), "export default function View() {\n  return null;\n}\n");
    writeFileSync(join(dir, "logic.ts"), `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "${GOOF_ID}",
  initialState: { count: 0 },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
    }
  },
});
`);
    const validate = async (controls, actions) => {
      writeFileSync(join(dir, "controls.ts"), controlsSource(controls, actions));
      return await d.rpc("goofs.validate", { goofId: GOOF_ID });
    };

    const params = [
      { id: "count", label: "Count", min: 1, max: 5, default: 2 },
      { id: "size", label: "Size", min: 1, max: 10, default: 4 },
    ];
    const bindings = [
      { id: "tomato", command: "!tomato", editable: true, enabled: false, cooldown: 5, globalCooldown: 7, audience: "Subscribers or VIPs", values: { count: 3, size: 5 } },
      { id: "splash", command: "!Splash_2", editable: true },
      { id: "cheer", cheer: 100, enabled: false, values: { size: 6 } },
      { id: "bits", cheer: 1000000 },
      { id: "chat", command: "!chat", values: { count: 1 } },
      { id: "points", reward: "Tomato Barrage", values: { count: 4, size: 8 } },
      { id: "redeem", reward: "Hydrate", editable: true, values: { count: 2 } },
    ];
    const actions = [{ id: "throw", label: "Throw tomatoes", parameters: params, bindings }];
    const validation = await validate([], actions);
    assert(validation.ok === true && validation.status === "ready",
      "editable and static action bindings validate: " + JSON.stringify(validation.report?.diagnostics ?? []).slice(0, 900));
    const contract = validation.report?.controlsContract;
    assert(contract && typeof contract.fingerprint === "string" && contract.fingerprint.length > 0, "controls contract carries a fingerprint");
    const controls = contract.controls;
    assert(Array.isArray(controls), "controls contract lists expanded controls");
    assertEqual(controls.length, 30, "editable commands, rewards, cheers and arguments expand to the expected controls");
    assertEqual(new Set(controls.map(c => c.id)).size, controls.length, "expanded control ids are unique");
    const byId = new Map(controls.map(c => [c.id, c]));
    const control = (id, label) => {
      const value = byId.get(id);
      assert(value, label + " emits control " + id);
      return value;
    };
    const expectedTriggerIds = [];
    for (const binding of bindings) {
      for (const param of params) {
        const id = binding.id + "_" + param.id;
        const expected = {
          id, kind: "slider", group: "ready.argument", label: param.label,
          min: param.min, max: param.max, step: 1,
          default: binding.values?.[param.id] ?? param.default,
          actionId: "throw", actionLabel: "Throw tomatoes", bindingId: binding.id,
        };
        if (binding.command !== undefined) expected.command = binding.command;
        if (binding.reward !== undefined) expected.reward = binding.reward;
        if (binding.cheer !== undefined) expected.cheer = binding.cheer;
        const actual = control(id, "argument");
        expectFields(actual, expected, "argument " + id);
        if (binding.cheer !== undefined) expectAbsent(actual, ["command", "reward"], "argument " + id);
        else expectAbsent(actual, ["cheer"], "argument " + id);
      }
      if (binding.command !== undefined && binding.editable === true) {
        const metadata = { actionId: "throw", actionLabel: "Throw tomatoes", bindingId: binding.id, command: binding.command };
        const defs = [
          { id: binding.id + "_enabled", kind: "toggle", group: "ready.trigger", default: binding.enabled ?? true, ...metadata },
          { id: binding.id + "_command", kind: "text", group: "ready.trigger", default: binding.command, ...metadata },
          { id: binding.id + "_audience", kind: "select", group: "ready.trigger", default: binding.audience ?? "Everyone", options: AUDIENCES, ...metadata },
          { id: binding.id + "_cooldown", kind: "slider", group: "ready.trigger", default: binding.cooldown ?? 0, min: 0, max: 3600, step: 1, ...metadata },
          { id: binding.id + "_global_cooldown", kind: "slider", group: "ready.trigger", default: binding.globalCooldown ?? 0, min: 0, max: 3600, step: 1, ...metadata },
        ];
        for (const expected of defs) {
          const actual = control(expected.id, "trigger");
          expectFields(actual, expected, "trigger " + expected.id);
          expectAbsent(actual, ["cheer", "reward"], "trigger " + expected.id);
          expectedTriggerIds.push(expected.id);
        }
      } else if (binding.reward !== undefined && binding.editable === true) {
        const metadata = { actionId: "throw", actionLabel: "Throw tomatoes", bindingId: binding.id, reward: binding.reward };
        const defs = [
          { id: binding.id + "_reward_id", kind: "text", group: "ready.trigger", default: "", ...metadata },
          { id: binding.id + "_reward_title", kind: "text", group: "ready.trigger", default: binding.reward, ...metadata },
        ];
        for (const expected of defs) {
          const actual = control(expected.id, "trigger");
          expectFields(actual, expected, "trigger " + expected.id);
          expectAbsent(actual, ["command", "cheer"], "trigger " + expected.id);
          expectedTriggerIds.push(expected.id);
        }
      } else if (binding.cheer !== undefined) {
        const metadata = { actionId: "throw", actionLabel: "Throw tomatoes", bindingId: binding.id, cheer: binding.cheer };
        const defs = [
          { id: binding.id + "_enabled", kind: "toggle", group: "ready.trigger", default: binding.enabled ?? true, ...metadata },
          { id: binding.id + "_bits", kind: "slider", group: "ready.trigger", default: binding.cheer, min: 1, max: 1000000, step: 1, ...metadata },
        ];
        for (const expected of defs) {
          const actual = control(expected.id, "trigger");
          expectFields(actual, expected, "trigger " + expected.id);
          expectAbsent(actual, ["command", "reward"], "trigger " + expected.id);
          expectedTriggerIds.push(expected.id);
        }
      }
    }
    assertEqual(
      controls.filter(c => c.group === "ready.trigger").map(c => c.id).sort(),
      expectedTriggerIds.sort(),
      "only editable command, reward and cheer bindings expand ready.trigger controls",
    );
    for (const id of ["chat", "points"]) {
      assertEqual(controls.filter(c => c.bindingId === id && c.group === "ready.trigger").length, 0, id + " static binding emits no trigger controls");
    }

    const expectRejected = async (label, spec) => {
      const rejected = await validate(spec.controls ?? [], spec.actions ?? []);
      assert(rejected.ok === false, label + " is rejected");
      const errors = (rejected.report?.diagnostics ?? []).filter(d => d.severity === "error");
      assert(errors.length > 0, label + " reports an error diagnostic");
      assert(errors.some(d => typeof d.path === "string" && d.path.endsWith("controls.ts")),
        label + " error points at controls.ts: " + JSON.stringify(errors).slice(0, 500));
    };
    const param = { id: "count", label: "Count", min: 1, max: 5, default: 2 };
    const actionWith = (actionBindings, parameters = [param]) => [
      { id: "throw", label: "Throw tomatoes", parameters, bindings: actionBindings },
    ];

    await expectRejected("binding mixing command and reward", {
      actions: actionWith([{ id: "mix", command: "!mix", reward: "Reward" }]),
    });
    await expectRejected("editable command mixing cheer", {
      actions: actionWith([{ id: "mix", command: "!mix", editable: true, cheer: 100 }]),
    });
    await expectRejected("cheer binding mixing command", {
      actions: actionWith([{ id: "mix", cheer: 100, command: "!mix" }]),
    });
    await expectRejected("reward binding with editable false", {
      actions: actionWith([{ id: "reward", reward: "Reward", editable: false }]),
    });
    await expectRejected("editable reward mixing command", {
      actions: actionWith([{ id: "mix", reward: "Reward", command: "!mix", editable: true }]),
    });
    await expectRejected("editable reward with enabled control", {
      actions: actionWith([{ id: "bad", reward: "Reward", editable: true, enabled: false }]),
    });
    await expectRejected("editable reward with cooldown control", {
      actions: actionWith([{ id: "bad", reward: "Reward", editable: true, cooldown: 5 }]),
    });
    await expectRejected("duplicate binding id", {
      actions: actionWith([{ id: "dup", command: "!a" }, { id: "dup", reward: "Reward" }]),
    });
    await expectRejected("expanded trigger id colliding with an explicit control", {
      controls: [{ id: "tomato_enabled", label: "Collision", kind: "toggle" }],
      actions: actionWith([{ id: "tomato", command: "!tomato", editable: true }]),
    });
    await expectRejected("parameter named enabled colliding with editable trigger", {
      actions: actionWith([{ id: "tomato", command: "!tomato", editable: true }], [{ id: "enabled", label: "Enabled", min: 0, max: 1, default: 0 }]),
    });
    await expectRejected("parameter named bits colliding with cheer trigger", {
      actions: actionWith([{ id: "cheer", cheer: 100 }], [{ id: "bits", label: "Bits", min: 1, max: 10, default: 1 }]),
    });
    await expectRejected("expanded reward trigger id colliding with an explicit control", {
      controls: [{ id: "redeem_reward_id", label: "Collision", kind: "text" }],
      actions: actionWith([{ id: "redeem", reward: "Hydrate", editable: true }]),
    });
    await expectRejected("parameter named reward_title colliding with editable reward trigger", {
      actions: actionWith([{ id: "redeem", reward: "Hydrate", editable: true }], [{ id: "reward_title", label: "Title", min: 0, max: 1, default: 0 }]),
    });
    await expectRejected("editable command with invalid characters", {
      actions: actionWith([{ id: "bad", command: "!bad-command", editable: true }]),
    });
    await expectRejected("editable command longer than 32 characters", {
      actions: actionWith([{ id: "long", command: "!" + "a".repeat(33), editable: true }]),
    });
    await expectRejected("editable command with unknown audience", {
      actions: actionWith([{ id: "bad", command: "!bad", editable: true, audience: "Mods" }]),
    });
    await expectRejected("editable command with fractional cooldown", {
      actions: actionWith([{ id: "bad", command: "!bad", editable: true, cooldown: 1.5 }]),
    });
    await expectRejected("editable command with fractional global cooldown", {
      actions: actionWith([{ id: "bad", command: "!bad", editable: true, globalCooldown: 2.5 }]),
    });
    await expectRejected("editable command with cooldown over 3600", {
      actions: actionWith([{ id: "bad", command: "!bad", editable: true, cooldown: 3601 }]),
    });
    await expectRejected("cheer with fractional value", {
      actions: actionWith([{ id: "bad", cheer: 1.5 }]),
    });
    await expectRejected("cheer above 1000000", {
      actions: actionWith([{ id: "bad", cheer: 1000001 }]),
    });
    await expectRejected("editable trigger expansion exceeding 64 controls", {
      actions: actionWith(Array.from({ length: 11 }, (_, index) => ({
        id: "cmd" + index, command: "!cmd" + index, editable: true,
      }))),
    });
    await expectRejected("editable reward expansion exceeding 64 controls", {
      actions: actionWith(Array.from({ length: 22 }, (_, index) => ({
        id: "reward" + index, reward: "Reward " + index, editable: true,
      }))),
    });
    await expectRejected("direct ready.trigger control", {
      controls: [{ id: "manual", label: "Manual", kind: "toggle", group: "ready.trigger" }],
      actions: [],
    });
  } finally {
    await d.close();
  }
}
