import { isJsonObject, type JsonValue } from "@goofs/goof-sdk";

import type { GoalEvent, GoalEventKind } from "./state";

/** The event kinds that count towards the goal. */
export function kindOf(raw: string): GoalEventKind | "" {
  const name = raw.toLowerCase();
  if (name === "subscription") return "subscription";
  if (name === "resubscription") return "resubscription";
  if (name === "gift") return "gift";
  if (name === "cheer") return "cheer";
  if (name === "follow") return "follow";
  if (name === "raid") return "raid";
  return "";
}

/** How many points one event is worth: cheer bits and raid viewers count in hundreds. */
export function pointsFor(kind: GoalEventKind, amount: number): number {
  if (kind === "cheer") return Math.max(1, Math.floor(amount / 100));
  if (kind === "raid") return Math.max(1, Math.floor(amount / 100));
  if (kind === "gift") return Math.max(1, amount);
  return 1;
}

function numberOf(value: JsonValue | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

/** Reads one Twitch event payload into the tracker event shape. */
export function fromPayload(
  payload: JsonValue,
  fallbackId: string,
  fallbackKind: GoalEventKind | "",
  fallbackAtMs: number,
): GoalEvent | undefined {
  if (!isJsonObject(payload)) return undefined;
  const declared = textOf(payload["kind"]) || textOf(payload["type"]);
  const gift = payload["isGift"] === true || payload["gift"] === true;
  let kind = kindOf(declared);
  if (gift && (kind === "" || kind === "subscription")) kind = "gift";
  if (kind === "") kind = fallbackKind;
  if (kind === "") return undefined;
  const amount = Math.max(0, Math.trunc(numberOf(payload["amount"])));
  const atMs = payload["atMs"] === undefined ? fallbackAtMs : numberOf(payload["atMs"]);
  const user = (
    textOf(payload["userName"]) ||
    textOf(payload["user_name"]) ||
    textOf(payload["user"])
  ).slice(0, 64);
  const id = (textOf(payload["id"]) || fallbackId).slice(0, 64);
  return {
    id,
    kind,
    user,
    amount: Math.min(amount, 1000000),
    points: Math.min(pointsFor(kind, Math.min(amount, 1000000)), 100000),
    atMs: Math.max(0, Math.min(4102444800000, Math.trunc(atMs))),
  };
}
