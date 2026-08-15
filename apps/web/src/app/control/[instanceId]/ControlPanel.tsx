"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot, PlatformAction, RuntimeEvent } from "@goofs/types";
import { GoofControls } from "./GoofControls";

interface LogLine {
  level: string;
  message: string;
  at: string;
}

export function ControlPanel({
  snapshot,
  overlayUrl,
  wsUrl,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  wsUrl: string;
}) {
  const instanceId = snapshot.instance.id;

  const [controls, setControls] = useState<ControlDescriptor[]>(snapshot.state.controls);
  const [values, setValues] = useState<Record<string, ControlValue>>(
    snapshot.instance.controlValues
  );
  const [running, setRunning] = useState(snapshot.running);
  const [chatMode, setChatMode] = useState<ChatMode>(snapshot.chatMode);
  const [goofState, setGoofState] = useState<unknown>(snapshot.state.data);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef(snapshot.state.version);

  const resync = useCallback(async () => {
    const res = await fetch(`/api/instances/${instanceId}/snapshot`, { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as { snapshot: InstanceSnapshot };
    applySnapshot(body.snapshot);
  }, [instanceId]);

  function applySnapshot(next: InstanceSnapshot) {
    setControls(next.state.controls);
    setValues(next.instance.controlValues);
    setRunning(next.running);
    setChatMode(next.chatMode);
    setGoofState(next.state.data);
    versionRef.current = next.state.version;
  }

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(`${wsUrl}/goof/${instanceId}`);

      socket.addEventListener("open", () => void resync());
      socket.addEventListener("close", () => {
        if (!disposed) setTimeout(connect, 1000);
      });
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(event.data as string) as RuntimeEvent;

        switch (message.type) {
          case "controls":
            // A goof may re-declare at any time — the panel is a view of the current
            // declaration, not of a list fixed when the page loaded.
            setControls(message.controls);
            break;
          case "state":
            if (message.version < versionRef.current) break;
            versionRef.current = message.version;
            setGoofState(message.data);
            break;
          case "lifecycle":
            setRunning(message.running);
            break;
          case "log":
            setLogs((prev) => [
              { level: message.level, message: message.message, at: message.at },
              ...prev,
            ].slice(0, 50));
            break;
        }
      });
    };

    connect();
    return () => {
      disposed = true;
      socket?.close();
    };
  }, [instanceId, wsUrl, resync]);

  const dispatchControl = useCallback(
    async (controlId: string, value: ControlValue) => {
      setError(null);
      // Optimistic, so typing into a valued control doesn't wait on a round trip to show.
      setValues((prev) => ({ ...prev, [controlId]: value }));

      const res = await fetch(`/api/instances/${instanceId}/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ controlId, value }),
      });
      const body = (await res.json()) as { ok: boolean; error?: string; handled?: boolean };

      if (!body.ok) {
        setError(body.error ?? "Control dispatch failed");
        void resync();
        return;
      }
      if (body.handled === false) {
        setError(`Nothing is listening for "${controlId}".`);
      }
    },
    [instanceId, resync]
  );

  const platform = useCallback(
    async (action: PlatformAction) => {
      setError(null);
      const res = await fetch(`/api/instances/${instanceId}/platform`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action),
      });
      const body = (await res.json()) as {
        ok: boolean;
        error?: string;
        snapshot?: InstanceSnapshot;
      };
      if (!body.ok) {
        setError(body.error ?? "Platform action failed");
        return;
      }
      if (body.snapshot) applySnapshot(body.snapshot);
    },
    [instanceId]
  );

  const upload = useCallback(async (file: File): Promise<string | null> => {
    const form = new FormData();
    form.set("file", file);
    const res = await fetch("/api/uploads", { method: "POST", body: form });
    const body = (await res.json()) as { ok: boolean; url?: string; error?: string };
    if (!body.ok) {
      setError(body.error ?? "Upload failed");
      return null;
    }
    return body.url ?? null;
  }, []);

  return (
    <div className="panel">
      <header>
        <div>
          <h1>{snapshot.definition.name}</h1>
          <p className="muted">{snapshot.definition.description}</p>
        </div>
        <span className={running ? "badge running" : "badge"}>
          {running ? "running" : "stopped"}
        </span>
      </header>

      {error ? <div className="error">{error}</div> : null}

      <section>
        <h2>Goof controls</h2>
        <GoofControls
          controls={controls}
          values={values}
          disabled={!running}
          onDispatch={dispatchControl}
          onUpload={upload}
        />
        {!running ? (
          <p className="muted">Start the goof to use its controls.</p>
        ) : null}
      </section>

      {/*
        Platform controls are deliberately their own section. Mixing them into the same list
        as a goof's own controls is part of what made closing that union feel natural the
        first time round.
      */}
      <section className="platform">
        <h2>Platform</h2>

        <div className="control-group">
          {running ? (
            <button onClick={() => void platform({ type: "stop" })}>Stop goof</button>
          ) : (
            <button onClick={() => void platform({ type: "start" })}>Start goof</button>
          )}
          <button className="danger" onClick={() => void platform({ type: "resetState" })}>
            Reset goof state
          </button>
        </div>

        <div className="control-group">
          <h3>Chat source</h3>
          <div className="row">
            <button
              className={chatMode === "dry" ? "active" : ""}
              onClick={() => void platform({ type: "setChatMode", mode: "dry" })}
            >
              Dry-mode
            </button>
            <button
              className={chatMode === "live" ? "active" : ""}
              onClick={() => void platform({ type: "setChatMode", mode: "live" })}
            >
              Live Twitch
            </button>
          </div>
          <InjectChat onInject={(userLogin, text) =>
            void platform({ type: "injectChatMessage", userLogin, text })
          } />
        </div>

        <div className="control-group">
          <h3>OBS Browser Source</h3>
          <input readOnly value={overlayUrl} onFocus={(e) => e.currentTarget.select()} />
          <p className="muted">
            Add as a Browser Source. Tick &ldquo;Control audio via OBS&rdquo; so speech plays
            without a click.
          </p>
        </div>
      </section>

      <details>
        <summary>Goof state (opaque to the platform)</summary>
        <pre>{JSON.stringify(goofState, null, 2)}</pre>
      </details>

      {logs.length > 0 ? (
        <details open>
          <summary>Log</summary>
          <ul className="logs">
            {logs.map((line, i) => (
              <li key={`${line.at}-${i}`} className={line.level}>
                {line.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function InjectChat({ onInject }: { onInject: (userLogin: string, text: string) => void }) {
  const [user, setUser] = useState("pixel_pat");
  const [text, setText] = useState("");

  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        onInject(user.trim() || "tester", text);
        setText("");
      }}
    >
      <input
        value={user}
        onChange={(e) => setUser(e.target.value)}
        placeholder="username"
        style={{ maxWidth: "10rem" }}
      />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="simulated chat message (try !play)"
      />
      <button type="submit">Send</button>
    </form>
  );
}
