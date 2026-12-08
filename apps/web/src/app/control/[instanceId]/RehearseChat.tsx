"use client";

import { useMemo, useState } from "react";
import type { ChatMessage } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot, RuntimeEvent } from "@goofs/types";
import { ChatFeed, ChatHead } from "./ChatFeed";

/** The take-progress events for the run currently on screen. */
export type TakeEvent = Extract<RuntimeEvent, { type: "take" }>;

export interface ActiveTake {
  index: number;
  name: string;
  mode: "auto" | "step";
}

/**
 * Test-mode rehearsal controls — takes, filler, inject — never reach the live channel.
 * The compose box sends only as a named fake viewer.
 */
export function RehearseChat({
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
  return (
    <div className="tc">
      <ChatHead pool={pool} />

      <ChatFeed
        messages={messages}
        empty={
          chatMode === "dry"
            ? "Quiet. Play a take, turn on background chatter, or type below."
            : "Waiting for your channel."
        }
      />

      {chatMode === "dry" ? (
        <>
          <div className="tc-takes">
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
          </div>
          <div>
            <Compose onInject={onInject} />
          </div>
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
            aria-pressed={mode === "auto"}
            onClick={() => setMode("auto")}
          >
            Auto
          </button>
          <button
            className={mode === "step" ? "seg-on" : ""}
            aria-pressed={mode === "step"}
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
