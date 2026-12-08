"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot } from "@goofs/types";
import type { TakeEvent } from "./ControlPanel";
import { G } from "./guide/Guide";

/**
 * Test-mode rehearsal controls — takes, filler, inject — never reach the live channel.
 * The compose box sends only as a named fake viewer.
 */

export interface ActiveTake {
  index: number;
  name: string;
  mode: "auto" | "step";
}

export function TwitchChat({
  chatMode,
  running,
  rehearsal,
  pool,
  messages,
  activeTake,
  takeEvents,
  onInject,
  onPlayTake,
  onCloseTake,
  onTakeStep,
  onSetFiller,
}: {
  chatMode: ChatMode;
  running: boolean;
  rehearsal: InstanceSnapshot["rehearsal"];
  pool: InstanceSnapshot["state"]["pool"];
  messages: ChatMessage[];
  activeTake: ActiveTake | null;
  takeEvents: TakeEvent[];
  onInject: (userLogin: string, text: string) => void;
  onPlayTake: (index: number, mode: "auto" | "step") => void;
  onCloseTake: () => void;
  onTakeStep: () => void;
  onSetFiller: (on: boolean) => void;
}) {
  const feedRef = useRef<HTMLDivElement>(null);
  const poolCommands = Object.keys(pool);
  /** Whether the reader is at the bottom of the feed, so new messages do not yank them down. */
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const onScroll = () => {
      setPinned(feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24);
    };
    feed.addEventListener("scroll", onScroll, { passive: true });
    return () => feed.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed || !pinned) return;
    feed.scrollTop = feed.scrollHeight;
  }, [messages, pinned]);

  const jumpToLatest = () => {
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
    setPinned(true);
  };

  return (
    <div className="tc">
      <div className="tc-head">
        <span>Stream Chat</span>
        {poolCommands.length > 0 ? (
          <G id="pool" as="span" className="tc-pool">
            {Object.entries(pool).map(([command, viewers]) => (
              <span className="tc-pool-chip" key={command}>
                <code>{command}</code> {viewers.length}
              </span>
            ))}
          </G>
        ) : null}
      </div>

      <div className="tc-feed-wrap">
        <div className="tc-feed" ref={feedRef}>
          {messages.length === 0 ? (
            <p className="tc-empty">
              {chatMode === "dry"
                ? "Quiet. Play a take, turn on background chatter, or type below."
                : "Waiting for your channel."}
            </p>
          ) : (
            messages.map((m) => (
              <div className="tc-line" key={m.id}>
                <span className="tc-name" style={{ color: nameColor(m.userLogin) }}>
                  {m.displayName}
                </span>
                <span className="tc-colon">:</span> <span className="tc-text">{m.text}</span>
              </div>
            ))
          )}
        </div>

        {pinned ? null : (
          <button type="button" className="tc-latest" onClick={jumpToLatest}>
            Jump to latest
          </button>
        )}
      </div>

      {chatMode === "dry" ? (
        <>
          <G id="take" as="div" className="tc-takes">
            <TakeDeck
              rehearsal={rehearsal}
              activeTake={activeTake}
              takeEvents={takeEvents}
              running={running}
              onPlayTake={onPlayTake}
              onCloseTake={onCloseTake}
              onTakeStep={onTakeStep}
              onSetFiller={onSetFiller}
            />
          </G>
          <G id="inject" as="div">
            <Compose onInject={onInject} />
          </G>
        </>
      ) : (
        <p className="tc-note">
          Reading your real Twitch channel. Takes, background chatter and injection only reach
          simulated chat — switch the source to Simulated to rehearse.
        </p>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------------------- */

function TakeDeck({
  rehearsal,
  activeTake,
  takeEvents,
  running,
  onPlayTake,
  onCloseTake,
  onTakeStep,
  onSetFiller,
}: {
  rehearsal: InstanceSnapshot["rehearsal"];
  activeTake: ActiveTake | null;
  takeEvents: TakeEvent[];
  running: boolean;
  onPlayTake: (index: number, mode: "auto" | "step") => void;
  onCloseTake: () => void;
  onTakeStep: () => void;
  onSetFiller: (on: boolean) => void;
}) {
  const [mode, setMode] = useState<"auto" | "step">("auto");

  const { featured, checks } = useMemo(() => {
    const watchable = rehearsal.takes.filter((t) => t.beats >= 2);
    return watchable.length === 0
      ? { featured: rehearsal.takes, checks: [] as typeof rehearsal.takes }
      : { featured: watchable, checks: rehearsal.takes.filter((t) => t.beats < 2) };
  }, [rehearsal.takes]);

  const progress = useMemo(() => {
    const steps = takeEvents.filter((e) => e.phase === "step");
    return {
      last: steps[steps.length - 1],
      asserts: takeEvents.filter((e) => e.phase === "assert"),
      done: takeEvents.find((e) => e.phase === "done"),
    };
  }, [takeEvents]);

  if (activeTake) {
    const inFlight = !progress.done && rehearsal.playing !== null;
    const failed = progress.asserts.some((a) => !a.passed);
    return (
      <div className="tc-playing">
        <div className="tc-playing-head">
          <strong>{activeTake.name}</strong>
          <span className="tc-playing-actions">
            {activeTake.mode === "step" && inFlight ? (
              <button onClick={onTakeStep}>Next</button>
            ) : null}
            <button className="danger" onClick={onCloseTake}>
              {inFlight ? "Stop" : "Close"}
            </button>
          </span>
        </div>
        <p className="tc-playing-step">
          {progress.done
            ? progress.done.stopped
              ? "Stopped."
              : failed
                ? "Finished — an assertion failed."
                : "Done — everything checked out."
            : progress.last
              ? `${progress.last.step + 1}. ${progress.last.label}`
              : "Resetting…"}
        </p>
        {progress.asserts.length > 0 ? (
          <ul className="tc-asserts">
            {progress.asserts.map((a, i) => (
              <li key={i} className={a.passed ? "pass" : "fail"}>
                <span className="tc-tick">{a.passed ? "✓" : "✗"}</span> {a.label}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <div className="tc-takes-head">
        <span>Takes</span>
        <span className="seg seg-sm">
          <button
            className={mode === "auto" ? "seg-on" : ""}
            onClick={() => setMode("auto")}
          >
            Auto
          </button>
          <button
            className={mode === "step" ? "seg-on" : ""}
            onClick={() => setMode("step")}
          >
            Step
          </button>
        </span>
      </div>

      {rehearsal.takes.length === 0 ? (
        <p className="tc-empty">This goof ships no test cases to play.</p>
      ) : (
        <>
          <ul className="tc-take-list">
            {featured.map((take) => (
              <TakeRow key={take.index} take={take} onPlay={() => onPlayTake(take.index, mode)} />
            ))}
          </ul>
          {checks.length > 0 ? (
            <details className="tc-take-checks">
              <summary>
                {checks.length} quick check{checks.length === 1 ? "" : "s"}
              </summary>
              <ul className="tc-take-list">
                {checks.map((take) => (
                  <TakeRow
                    key={take.index}
                    take={take}
                    onPlay={() => onPlayTake(take.index, mode)}
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}

      <div className="tc-take-foot">
        <label className="tc-filler">
          <input
            type="checkbox"
            checked={rehearsal.filler}
            onChange={(e) => onSetFiller(e.target.checked)}
          />
          Background chatter
        </label>
        <span className="tc-take-note">
          {running
            ? "Playing a take resets this goof's state."
            : "Playing a take starts the goof and resets its state."}
        </span>
      </div>
    </>
  );
}

function TakeRow({
  take,
  onPlay,
}: {
  take: InstanceSnapshot["rehearsal"]["takes"][number];
  onPlay: () => void;
}) {
  return (
    <li>
      <button className="tc-take" onClick={onPlay}>
        <span className="tc-take-play">▶</span> {take.name}
        {take.demonstrates ? (
          <span className="tc-take-demo">scenario {take.demonstrates}</span>
        ) : null}
      </button>
    </li>
  );
}

function Compose({ onInject }: { onInject: (userLogin: string, text: string) => void }) {
  const [user, setUser] = useState("pixel_pat");
  const [text, setText] = useState("");

  return (
    <form
      className="tc-compose"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        onInject(user.trim() || "tester", text);
        setText("");
      }}
    >
      <input
        className="tc-compose-user"
        value={user}
        onChange={(e) => setUser(e.target.value)}
        placeholder="username"
        aria-label="Send as"
      />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Send a message, or a join command"
        aria-label="Message"
      />
      <button type="submit" className="tc-send">
        Chat
      </button>
    </form>
  );
}

/* --------------------------------------------------------------------------------------- */

/** Name colours, each at least 5.4:1 on `--surface`. Twitch's own palette fails on this background. */
const NAME_COLORS = [
  "#ff6b6b",
  "#ff9f6b",
  "#ffd166",
  "#b6e36b",
  "#7ee081",
  "#5fe3c0",
  "#5fd6e8",
  "#74c0fc",
  "#9775fa",
  "#e08bff",
  "#f783ac",
  "#ffa8b3",
];

function nameColor(login: string): string {
  let hash = 0;
  for (let i = 0; i < login.length; i++) hash = (hash * 31 + login.charCodeAt(i)) | 0;
  return NAME_COLORS[Math.abs(hash) % NAME_COLORS.length];
}
