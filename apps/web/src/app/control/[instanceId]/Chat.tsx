"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatTurn, RunEvent, RunJob } from "@goofs/types";
import { RunView } from "@/app/_home/RunView";

/** Each message is a job, followed exactly as a build is; the result is a new version, an unchanged answer, or a refusal. */

const POLL_MS = 2000;

export function Chat({ instanceId, canRevise, onChanged }: {
  instanceId: string;
  /** False for a library goof: the streamer's own copy is made before the message is sent. */
  canRevise: boolean;
  /** A turn settled — the version list and the panel both have something new to show. */
  onChanged: () => void;
}) {
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [text, setText] = useState("");
  /** The message in flight, kept so "build it anyway" can resend the one that was refused. */
  const [sent, setSent] = useState("");
  const [job, setJob] = useState<RunJob | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, because the caller passes a fresh arrow every render and the poll must not be torn
  // down and restarted each time the panel re-renders.
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/instances/${instanceId}/chat`);
      const body = (await res.json()) as { ok: boolean; messages?: ChatTurn[]; error?: string };
      if (!res.ok || !body.ok || !body.messages) {
        setError(body.error ?? "Could not load the conversation.");
        return;
      }
      setMessages(body.messages);
    } catch {
      setError("Could not reach the server.");
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const jobId = job?.id;
  const running = job?.status === "running";

  useEffect(() => {
    if (!running || jobId === undefined) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/goofs/${jobId}`);
      const body = (await res.json()) as { ok: boolean; job?: RunJob; events?: RunEvent[]; error?: string };
      if (cancelled) return;

      if (!res.ok || !body.job) {
        setError(body.error ?? "Lost track of that message — the server may have restarted.");
        setJob(null);
        setEvents([]);
        return;
      }
      setJob(body.job);
      setEvents(body.events ?? []);
      if (body.job.status !== "running") {
        // The reply is a message and a changed turn is a version: both are the server's to tell,
        // so both are re-read rather than guessed at from the events.
        void load();
        changed.current();
        // The box keeps the message until the turn is answered, so a refusal can be reworded.
        if (body.job.status === "done") setText("");
      }
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, running, load]);

  const send = async (message: string, override = false) => {
    setError(null);
    setSending(true);
    setSent(message);
    try {
      if (!canRevise) {
        const fork = await fetch(`/api/instances/${instanceId}/fork`, { method: "POST" });
        if (!fork.ok) throw new Error("Could not make your own copy of this goof.");
        changed.current();
      }
      const res = await fetch(`/api/instances/${instanceId}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: message, override }),
      });
      const body = (await res.json()) as { ok: boolean; job?: RunJob; error?: string };
      if (!body.ok || !body.job) throw new Error(body.error ?? "Could not send that.");
      // On an override the message is already on screen, and the server has it once.
      if (!override) {
        setMessages((current) => [...current, { role: "streamer", text: message, at: Date.now() }]);
      }
      setJob(body.job);
      setEvents([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="chat">
      {messages.length === 0 ? <p className="muted">Ask for a change, or ask how something works.</p> : null}
      <div className="chat-turns" role="log" aria-live="polite" aria-label="Conversation">
        {messages.map((message, index) => (
          <p
            key={index}
            className={message.role === "streamer" ? "chat-turn chat-turn-streamer" : "chat-turn"}
          >
            <strong>{message.role === "streamer" ? "You" : "Goof"}:</strong>{" "}
            <span className="chat-text">{message.text}</span>
          </p>
        ))}
      </div>

      <label className="field">
        <span>Say something</span>
        <textarea
          rows={2}
          value={text}
          placeholder="e.g. make the winner's name bigger, and clear it after 10 seconds"
          onChange={(event) => setText(event.target.value)}
          disabled={sending || running}
        />
      </label>
      {canRevise ? null : (
        <p className="muted hint">This is a library goof — sending a message makes your own copy of it first.</p>
      )}
      <button
        type="button"
        className="primary"
        disabled={!text.trim() || sending || running}
        onClick={() => void send(text.trim())}
      >
        {sending ? "Sending…" : running ? "Working on it…" : "Send"}
      </button>

      {error ? <p className="form-error">{error}</p> : null}

      {job ? <RunView job={job} events={events} onOverride={sent ? () => void send(sent, true) : undefined} /> : null}
    </section>
  );
}
