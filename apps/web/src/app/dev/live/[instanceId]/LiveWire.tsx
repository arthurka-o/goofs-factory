"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RuntimeEvent } from "@goofs/types";

/**
 * The wire, watched directly.
 *
 * Every other client in this repo consumes these frames and turns them into something —
 * pixels, a control list, a log line. This one deliberately does not: it shows the envelope,
 * says which runtime call produced it, and links to the trace that explains the rest. The
 * point is to make "the runtime is the only publisher and everything else is a subscriber"
 * observable rather than asserted.
 *
 * The dispatch form underneath is the same idea from the other direction: it sends a raw
 * `{ controlId, value }` with no deck, no descriptor and no validation, which is the fastest
 * way to see that nothing between the browser and the goof checks that a control exists.
 */

interface Entry {
  seq: number;
  at: string;
  kind: string;
  summary: string;
  origin: string;
  trace: { id: string; label: string };
  payload: unknown;
}

/** What produced each envelope, and where the rest of that story is written down. */
function annotate(event: RuntimeEvent): Omit<Entry, "seq" | "at" | "payload"> {
  switch (event.type) {
    case "state":
      return {
        kind: "state",
        summary: `version ${event.version}`,
        origin:
          "The goof published a patch; the instance mirrored it, handed it to the one writer, and fanned out on the leading edge of a ~33ms throttle.",
        trace: { id: "press", label: "A press on the panel" },
      };
    case "controls":
      return {
        kind: "controls",
        summary: `${event.controls.length} control${event.controls.length === 1 ? "" : "s"}`,
        origin:
          "The goof called controls.declare(). It may do that at any moment — the panel is a view of the current declaration, not of a list fixed at page load.",
        trace: { id: "start", label: "Starting a goof" },
      };
    case "lifecycle":
      return {
        kind: "lifecycle",
        summary: event.running ? "running" : "stopped",
        origin:
          "start() or stop() persisted the running flag first, then broadcast. Process shutdown does not send this — it suspends, leaving the flag alone.",
        trace: { id: "persist", label: "What survives a restart" },
      };
    case "speech":
      return {
        kind: "speech",
        summary: `as "${event.speaker}"`,
        origin:
          "The speech director synthesized a line, stored the bytes, and delivered. Nothing was persisted — speech is pure fan-out. The URL points at the runtime's own /tts route.",
        trace: { id: "speech", label: "From speak() to sound and motion" },
      };
    case "audio":
      return {
        kind: "audio",
        summary:
          event.controlId +
          (event.gain !== undefined || event.loop ? " (goof-triggered)" : ""),
        origin:
          event.gain !== undefined || event.loop
            ? "The goof called goof.audio.play(). The instance resolved the clip from the named control's value and fanned out; gain/loop ride the event. Declared as the `audio` capability."
            : "The panel pressed an audio control. The instance read the clip off the control's stored value and fanned out — no goof code, no capability, same platform-owned audio path as speech.",
        trace: { id: "press", label: "A press on the panel" },
      };
    case "audioStop":
      return {
        kind: "audioStop",
        summary: event.controlId,
        origin:
          "The goof called goof.audio.stop() — ending a clip it had started, most likely a looping music bed. The overlay tears that channel down.",
        trace: { id: "press", label: "A press on the panel" },
      };
    case "log":
      return {
        kind: `log · ${event.level}`,
        summary: event.message,
        origin:
          "Either the goof calling log(), or the platform warning about it — an undeclared capability warns once per instance and withholds nothing.",
        trace: { id: "start", label: "Starting a goof" },
      };
    case "chat":
      return {
        kind: "chat",
        summary: `${event.message.userLogin}: ${event.message.text}`,
        origin:
          "A message the goof saw, after filtering — real or simulated, the panel cannot tell. Pushed so the control panel's chat feed is the real thing; goof state is unaffected by whether anyone is watching.",
        trace: { id: "press", label: "A press on the panel" },
      };
    case "take":
      return {
        kind: `take · ${event.phase}`,
        summary:
          event.phase === "assert"
            ? `${event.passed ? "pass" : "FAIL"} — ${event.label}`
            : `step ${event.step}: ${event.label}`,
        origin:
          "A take is one of this goof's logic.test.ts cases replayed against the live instance. TakePlayer drives it through simulated chat and the control dispatch; every step and assertion streams here.",
        trace: { id: "start", label: "Starting a goof" },
      };
  }
}

export function LiveWire({
  instanceId,
  wsUrl,
  initialControlIds,
}: {
  instanceId: string;
  wsUrl: string;
  initialControlIds: string[];
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [connected, setConnected] = useState(false);
  const [controlId, setControlId] = useState(initialControlIds[0] ?? "");
  const [value, setValue] = useState("");
  const [probe, setProbe] = useState<{ request: string; response: string } | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}`);

      socket.addEventListener("open", () => setConnected(true));
      socket.addEventListener("close", () => {
        setConnected(false);
        if (!disposed) setTimeout(connect, 1000);
      });
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(event.data as string) as RuntimeEvent;
        const entry: Entry = {
          ...annotate(message),
          seq: ++seqRef.current,
          at: new Date().toISOString().slice(11, 23),
          payload: message,
        };
        setEntries((prev) => [entry, ...prev].slice(0, 200));
      });
    };

    connect();
    return () => {
      disposed = true;
      socket?.close();
    };
  }, [instanceId, wsUrl]);

  const dispatch = useCallback(async () => {
    const parsed = value === "" ? null : coerce(value);
    const body = { controlId, value: parsed };
    const res = await fetch(`/api/instances/${instanceId}/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as unknown;
    setProbe({
      request: `POST /api/instances/${instanceId}/control\n${JSON.stringify(body, null, 2)}`,
      response: `${res.status}\n${JSON.stringify(json, null, 2)}`,
    });
  }, [controlId, value, instanceId]);

  const snapshot = useCallback(async () => {
    const res = await fetch(`/api/instances/${instanceId}/snapshot`, { cache: "no-store" });
    const json = (await res.json()) as { snapshot?: { state?: { version?: number } } };
    setProbe({
      request: `GET /api/instances/${instanceId}/snapshot`,
      response: `${res.status} · state version ${json.snapshot?.state?.version ?? "?"}\n${JSON.stringify(
        json,
        null,
        2
      ).slice(0, 4000)}`,
    });
  }, [instanceId]);

  return (
    <div className="dev-wire-live">
      <section className="dev-sec">
        <div className="dev-live-head">
          <h2>Frames in</h2>
          <span className={connected ? "dev-pill on" : "dev-pill"}>
            {connected ? "subscribed" : "reconnecting"}
          </span>
          <span className="dev-lane-sub">
            ws · /goof/{instanceId} · read-only, like every other subscriber
          </span>
        </div>

        {entries.length === 0 ? (
          <p className="dev-note">
            Nothing yet. Press something in the panel, inject a chat message, or use the
            dispatch form below — every one of those ends up here.
          </p>
        ) : (
          <ol className="dev-frames">
            {entries.map((entry) => (
              <li className="dev-frame" key={entry.seq}>
                <header>
                  <span className="dev-frame-kind">{entry.kind}</span>
                  <span className="dev-frame-summary">{entry.summary}</span>
                  <span className="dev-frame-at">{entry.at}</span>
                </header>
                <p>{entry.origin}</p>
                <p className="dev-frame-trace">
                  <Link href={`/dev/traces/${entry.trace.id}`}>
                    trace: {entry.trace.label} →
                  </Link>
                </p>
                <details>
                  <summary>envelope</summary>
                  <pre className="dev-code">{JSON.stringify(entry.payload, null, 2)}</pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="dev-sec">
        <h2>Send something raw</h2>
        <p className="dev-note">
          No deck, no descriptor lookup, no validation: every layer between this box and the
          goof accepts any string. Only the goof&apos;s own handler registrations decide
          anything, and the answer comes back as <code>handled</code>.
        </p>
        <p className="dev-note">
          Worth doing once — a <em>declared</em> id is not automatically a <em>handled</em> one.
          A grid declares a single control (say <code>board</code>) and takes delivery of its
          cells through a prefix handler, so <code>board:7</code> is handled while the bare
          <code> board</code> is not, and neither was checked against the declaration anywhere.
        </p>

        <div className="dev-probe">
          <label className="dev-field">
            <span>controlId</span>
            <input
              value={controlId}
              onChange={(e) => setControlId(e.target.value)}
              placeholder="reroll"
            />
          </label>
          <label className="dev-field">
            <span>value (blank sends null)</span>
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="true · 3 · some text"
            />
          </label>
          <div className="dev-probe-actions">
            <button onClick={() => void dispatch()} disabled={controlId === ""}>
              POST control
            </button>
            <button className="btn-quiet" onClick={() => void snapshot()}>
              GET snapshot
            </button>
          </div>
        </div>

        {initialControlIds.length > 0 ? (
          <p className="dev-note">
            Currently declared:{" "}
            {initialControlIds.map((id) => (
              <button className="dev-chip" key={id} onClick={() => setControlId(id)}>
                {id}
              </button>
            ))}
          </p>
        ) : null}

        {probe ? (
          <div className="dev-probe-out">
            <div>
              <h3>request</h3>
              <pre className="dev-code">{probe.request}</pre>
            </div>
            <div>
              <h3>response</h3>
              <pre className="dev-code">{probe.response}</pre>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** The wire carries string | number | boolean | null, so a typed box has to pick one. */
function coerce(raw: string): string | number | boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  const asNumber = Number(raw);
  if (raw.trim() !== "" && !Number.isNaN(asNumber)) return asNumber;
  return raw;
}
