"use client";

import { useState, type ReactNode } from "react";
import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import type {
  ChatMode,
  InstanceSnapshot,
  InstanceUsage,
  PlatformAction,
  TtsProviderInfo,
  VoiceBinding,
} from "@goofs/types";
import { ActionDeck, settingControls } from "./ActionDeck";
import { G } from "./guide/Guide";

/**
 * The side rail, split by *how often you touch it* rather than by which subsystem owns it.
 *
 * Rehearse is used constantly before going live, Setup is configured once, and the developer
 * output is neither — it is diagnostics that happened to be the easiest thing to render. The
 * previous panel stacked all three in one column with the raw state dump and the log open by
 * default, which put a JSON blob in a streamer's face and buried the thing they actually came
 * for.
 */

type Tab = "rehearse" | "setup" | "dev";

interface LogLine {
  level: string;
  message: string;
  at: string;
}

export function RailTabs(props: {
  snapshot: InstanceSnapshot;
  chatMode: ChatMode;
  running: boolean;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  goofState: unknown;
  logs: LogLine[];
  overlayUrl: string;
  onPlatform: (action: PlatformAction) => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  const [tab, setTab] = useState<Tab>("rehearse");

  return (
    <div className="rail">
      <div className="rail-tabs" role="tablist">
        <TabButton id="rehearse" tab={tab} setTab={setTab}>
          Rehearse
        </TabButton>
        {/* The two tabs whose *existence* is the design decision get their pins here, on the
            tab itself, rather than inside the pane — a pin you can only reach by first opening
            the thing cannot explain why the thing is separate. */}
        <G id="setuptab" as="span" className="tab-wrap">
          <TabButton id="setup" tab={tab} setTab={setTab}>
            Setup
          </TabButton>
        </G>
        <G id="devtab" as="span" className="tab-wrap">
          <TabButton id="dev" tab={tab} setTab={setTab}>
            Developer
          </TabButton>
        </G>
      </div>

      <div className="rail-pane">
        {tab === "rehearse" ? <RehearsePane {...props} /> : null}
        {tab === "setup" ? <SetupPane {...props} /> : null}
        {tab === "dev" ? <DevPane {...props} /> : null}
      </div>
    </div>
  );
}

function TabButton({
  id,
  tab,
  setTab,
  children,
}: {
  id: Tab;
  tab: Tab;
  setTab: (t: Tab) => void;
  children: ReactNode;
}) {
  return (
    <button
      role="tab"
      aria-selected={tab === id}
      className={tab === id ? "rail-tab rail-tab-on" : "rail-tab"}
      onClick={() => setTab(id)}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------------------------- */

function RehearsePane({
  snapshot,
  chatMode,
  onPlatform,
}: {
  snapshot: InstanceSnapshot;
  chatMode: ChatMode;
  onPlatform: (action: PlatformAction) => void;
}) {
  const pools = Object.entries(snapshot.state.pool);

  return (
    <>
      <G id="chatmode" as="section" className="rail-sec">
        <h3>Chat source</h3>
        <div className="seg">
          <button
            className={chatMode === "dry" ? "seg-on" : ""}
            onClick={() => onPlatform({ type: "setChatMode", mode: "dry" })}
          >
            Rehearsal
          </button>
          <button
            className={chatMode === "live" ? "seg-on" : ""}
            onClick={() => onPlatform({ type: "setChatMode", mode: "live" })}
          >
            Live chat
          </button>
        </div>
        <p className="muted">
          {chatMode === "dry"
            ? "Same runtime, fake chat. The goof cannot tell the difference."
            : "Live Twitch has never been exercised against a real app. Treat it as unproven."}
        </p>
      </G>

      <G id="inject" as="section" className="rail-sec">
        <h3>Send a message</h3>
        <InjectChat
          onInject={(userLogin, text) =>
            onPlatform({ type: "injectChatMessage", userLogin, text })
          }
        />
      </G>

      <G id="cast" as="section" className="rail-sec">
        <h3>Fabricated audience</h3>
        <AudienceControls
          rehearsal={snapshot.rehearsal}
          poolCommands={Object.keys(snapshot.state.pool)}
          onPlatform={onPlatform}
        />
      </G>

      <G id="pool" as="section" className="rail-sec">
        <h3>Viewer pool</h3>
        {pools.length === 0 ? (
          <p className="muted">This goof runs no viewer pool.</p>
        ) : (
          pools.map(([command, viewers]) => (
            <div key={command} className="pool">
              <div className="pool-head">
                <code>{command}</code>
                <span className="muted">{viewers.length} joined</span>
              </div>
              {viewers.length === 0 ? (
                <p className="muted">
                  Empty. Send <code>{command}</code> above to join.
                </p>
              ) : (
                <div className="chips">
                  {viewers.map((v) => (
                    <span className="chip" key={v.userId}>
                      {v.displayName}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </G>
    </>
  );
}

function SetupPane({
  snapshot,
  overlayUrl,
  controls,
  values,
  running,
  onPlatform,
  onDispatch,
  onUpload,
}: {
  snapshot: InstanceSnapshot;
  overlayUrl: string;
  controls: ControlDescriptor[];
  values: Record<string, ControlValue>;
  running: boolean;
  onPlatform: (action: PlatformAction) => void;
  onDispatch: (controlId: string, value: ControlValue) => void;
  onUpload: (file: File) => Promise<string | null>;
}) {
  // What the goof did not claim for the desk: valued controls it left ungrouped. Anything
  // it grouped is an operating surface and belongs beside the board, not in here.
  const settings = settingControls(controls);

  return (
    <>
      <G id="obs" as="section" className="rail-sec">
        <h3>OBS Browser Source</h3>
        <input readOnly value={overlayUrl} onFocus={(e) => e.currentTarget.select()} />
        <p className="muted">
          Add as a Browser Source. Tick &ldquo;Control audio via OBS&rdquo; so speech plays
          without a click.
        </p>
      </G>

      {/* Split from Voices on purpose: "can this platform speak at all" and "which role gets
          which voice" fail independently, and the first one currently does. */}
      <G id="speech" as="section" className="rail-sec">
        <h3>Speech</h3>
        <p className="muted">
          {snapshot.tts.configured
            ? `${snapshot.tts.providers.length} vendor${
                snapshot.tts.providers.length === 1 ? "" : "s"
              } reachable: ${snapshot.tts.providers.map((p) => p.name).join(", ")}. A voice with
               no vendor of its own uses ${snapshot.tts.defaultProvider}.`
            : `No speech credentials configured — lines run silently (${snapshot.tts.defaultProvider}).`}
        </p>
      </G>

      {/* Transparency is a stated product requirement, not a diagnostic — a streamer paying
          per character has to be able to see what they are paying for without opening the
          developer tab. Raw quantities, because the token rates do not exist yet and a made-up
          number here would be worse than an honest one. */}
      <G id="spend" as="section" className="rail-sec">
        <h3>Spend</h3>
        <Spend usage={snapshot.usage} />
      </G>

      <G id="voices" as="section" className="rail-sec">
        <h3>Voices</h3>
        <VoiceBindings
          bindings={snapshot.instance.voiceBindings}
          requested={snapshot.requestedVoices}
          providers={snapshot.tts.providers}
          defaultProvider={snapshot.tts.defaultProvider}
          onSave={(bindings) => onPlatform({ type: "setVoiceBindings", bindings })}
        />
      </G>

      {settings.length > 0 ? (
        <section className="rail-sec">
          <h3>Goof settings</h3>
          <ActionDeck
            controls={settings}
            values={values}
            disabled={!running}
            onDispatch={onDispatch}
            onUpload={onUpload}
          />
        </section>
      ) : null}

      <G id="reset" as="section" className="rail-sec">
        <h3>Danger zone</h3>
        <button className="danger wide" onClick={() => onPlatform({ type: "resetState" })}>
          Reset goof state
        </button>
        <p className="muted">
          Clears everything this goof has accumulated. Your settings are kept.
        </p>
      </G>
    </>
  );
}

function DevPane({
  snapshot,
  goofState,
  logs,
}: {
  snapshot: InstanceSnapshot;
  goofState: unknown;
  logs: LogLine[];
}) {
  return (
    <>
      {/* The version is the throttle made visible: hold a control down and it climbs in steps,
          not per event. */}
      <G id="events" as="section" className="rail-sec">
        <h3>Live updates</h3>
        <p className="muted">
          State version <strong>{snapshot.state.version}</strong> · pushed over the socket,
          coalesced to about frame rate.
        </p>
      </G>

      <G id="log" as="section" className="rail-sec">
        <h3>Log</h3>
        {logs.length === 0 ? (
          <p className="muted">Nothing logged yet.</p>
        ) : (
          <ul className="logs">
            {logs.map((line, i) => (
              <li key={`${line.at}-${i}`} className={line.level}>
                {line.message}
              </li>
            ))}
          </ul>
        )}
      </G>

      <G id="state" as="section" className="rail-sec">
        <h3>Goof state · opaque to the platform</h3>
        <pre>{JSON.stringify(goofState, null, 2)}</pre>
      </G>
    </>
  );
}

/* ------------------------------------------------------------------------------------- */

/**
 * What this instance has actually spent, in the units vendors bill on.
 *
 * Deliberately not money and not goof tokens. The conversion rates are an open question, and
 * a placeholder currency figure on a streamer's screen would be believed — an unpriced
 * character count is visibly a raw quantity and cannot be mistaken for a bill.
 *
 * The provider is named because it is what makes the numbers mean anything: the same character
 * count costs differently per vendor, and switching vendor is a config change here.
 */
function plural(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

function Spend({ usage }: { usage: InstanceUsage }) {
  const nothing = usage.tts.calls === 0 && usage.llm.calls === 0;

  if (nothing) {
    return <p className="muted">Nothing metered yet. Speech and LLM calls are counted here.</p>;
  }

  return (
    <>
      <dl className="spend">
        {usage.tts.calls > 0 ? (
          <>
            <dt>Speech</dt>
            <dd>
              {usage.tts.characters.toLocaleString()} characters over{" "}
              {plural(usage.tts.calls, "line")}
            </dd>
          </>
        ) : null}
        {usage.llm.calls > 0 ? (
          <>
            <dt>LLM</dt>
            <dd>
              {usage.llm.inputTokens.toLocaleString()} in ·{" "}
              {usage.llm.outputTokens.toLocaleString()} out over{" "}
              {plural(usage.llm.calls, "call")}
            </dd>
          </>
        ) : null}
      </dl>
      <p className="muted">
        Via {usage.providers.join(", ")}. Counted per call since this goof was installed.
      </p>
    </>
  );
}

/**
 * Alias -> provider voice id. Aliases a goof has actually asked for are offered as one-click
 * additions, because otherwise a streamer has no way to discover what a generated goof decided
 * to call its voices.
 */
function VoiceBindings({
  bindings,
  requested,
  providers,
  defaultProvider,
  onSave,
}: {
  bindings: Record<string, VoiceBinding>;
  requested: string[];
  providers: TtsProviderInfo[];
  defaultProvider: string;
  onSave: (bindings: Record<string, VoiceBinding>) => void;
}) {
  type Row = [string, VoiceBinding];
  const [rows, setRows] = useState<Row[]>(Object.entries(bindings));

  const unbound = requested.filter((alias) => !rows.some(([name]) => name === alias));

  const commit = (next: Row[]) => {
    setRows(next);
    onSave(Object.fromEntries(next.filter(([alias]) => alias.trim() !== "")));
  };

  const edit = (index: number, patch: Partial<VoiceBinding> | { alias: string }) =>
    setRows(
      rows.map((row, i) => {
        if (i !== index) return row;
        const [alias, binding] = row;
        return "alias" in patch
          ? [patch.alias, binding]
          : [alias, { ...binding, ...patch }];
      })
    );

  const blank = (alias: string): Row => [alias, { provider: defaultProvider, voiceId: "" }];

  return (
    <>
      {rows.map(([alias, binding], index) => (
        <div className="voice-row" key={index}>
          <input
            value={alias}
            placeholder="role, e.g. narrator"
            onChange={(e) => edit(index, { alias: e.target.value })}
            onBlur={() => commit(rows)}
          />
          {/* The vendor sits on the binding, not on the deployment: a cheap voice for filler
              and an expensive one for the punchline is a judgement per role, and it is the
              only place a streamer can make it. */}
          <select
            value={binding.provider}
            aria-label={`Vendor for ${alias || "this role"}`}
            onChange={(e) => {
              // Voice ids are vendor-specific, so carrying one across a vendor change would
              // send a name the new vendor has never heard of. Cleared to its default instead.
              const next = rows.map((row, i): Row =>
                i === index ? [row[0], { provider: e.target.value, voiceId: "" }] : row
              );
              commit(next);
            }}
          >
            {providers.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
            {/* A vendor whose credentials went away still has to be visible, or the row would
                silently redraw as some other vendor the streamer never chose. */}
            {providers.some((p) => p.name === binding.provider) ? null : (
              <option value={binding.provider}>{binding.provider} (unreachable)</option>
            )}
          </select>
          <input
            value={binding.voiceId}
            placeholder={
              providers.find((p) => p.name === binding.provider)?.defaultVoiceId ?? "voice id"
            }
            onChange={(e) => edit(index, { voiceId: e.target.value })}
            onBlur={() => commit(rows)}
          />
          <button
            className="danger"
            aria-label={`Remove ${alias || "binding"}`}
            onClick={() => commit(rows.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </div>
      ))}

      <div className="row">
        <button onClick={() => setRows([...rows, blank("")])}>Add voice</button>
        {unbound.map((alias) => (
          <button key={alias} onClick={() => setRows([...rows, blank(alias)])}>
            + {alias}
          </button>
        ))}
      </div>

      {rows.length === 0 && unbound.length === 0 ? (
        <p className="muted">
          No roles requested yet. They appear here once the goof actually asks to speak.
        </p>
      ) : (
        <p className="muted">
          Leave a voice id empty to use that vendor&rsquo;s default voice.
        </p>
      )}
    </>
  );
}


/**
 * The rehearsal cast, and the burst.
 *
 * Separate from "Send a message" because they answer different questions. Injection is for
 * saying one specific thing — the emoji-only message, the exact command. The cast is for
 * getting a goof into a *state* worth looking at, which for anything pool-based means twelve
 * people opting in, and typing that by hand is how rehearsal stops getting done.
 */
function AudienceControls({
  rehearsal,
  poolCommands,
  onPlatform,
}: {
  rehearsal: InstanceSnapshot["rehearsal"];
  poolCommands: string[];
  onPlatform: (action: PlatformAction) => void;
}) {
  const [rate, setRate] = useState(12);
  const [burst, setBurst] = useState(50);

  return (
    <>
      <div className="seg">
        <button
          className={rehearsal.autoChatter ? "seg-on" : ""}
          onClick={() =>
            onPlatform({ type: "startAutoChatter", messagesPerMinute: rate })
          }
        >
          Chatting
        </button>
        <button
          className={rehearsal.autoChatter ? "" : "seg-on"}
          onClick={() => onPlatform({ type: "stopAutoChatter" })}
        >
          Quiet
        </button>
      </div>

      <label className="field">
        <span>Messages per minute</span>
        <input
          type="number"
          min={1}
          max={600}
          value={rate}
          onChange={(e) => setRate(Number(e.target.value) || 1)}
        />
      </label>

      <p className="muted">
        {rehearsal.castSize} fabricated viewers with stable names. They opt into whatever
        commands the goof registered
        {poolCommands.length > 0 ? (
          <>
            {" — right now "}
            {poolCommands.map((command, i) => (
              <span key={command}>
                {i > 0 ? ", " : ""}
                <code>{command}</code>
              </span>
            ))}
          </>
        ) : (
          <> — this goof registers none</>
        )}
        .
      </p>

      <div className="burst">
        <input
          type="number"
          min={1}
          max={500}
          value={burst}
          onChange={(e) => setBurst(Number(e.target.value) || 1)}
          aria-label="Burst size"
        />
        <button onClick={() => onPlatform({ type: "burstChat", count: burst })}>
          Burst
        </button>
        {poolCommands.map((command) => (
          <button
            key={command}
            onClick={() => onPlatform({ type: "burstChat", count: burst, command })}
          >
            Burst {command}
          </button>
        ))}
      </div>

      <p className="muted">
        A burst is the only thing here that exercises the drop policy, the channel budget, and
        the coalesced state pushes — none of them engage at a conversational rate.
      </p>

      {/*
        Named rather than implied. If the fixture is writing these lines, the streamer should
        know the words are scripted and cost nothing — and if a real vendor is, they should
        know a rehearsal left running is spending money.
      */}
      <p className="muted">
        Lines written by <code>{rehearsal.generation.provider}</code>
        {rehearsal.generation.real
          ? " — a real model, so this costs what it costs."
          : " — scripted, no credentials and no spend."}
      </p>
    </>
  );
}

function InjectChat({ onInject }: { onInject: (userLogin: string, text: string) => void }) {
  const [user, setUser] = useState("pixel_pat");
  const [text, setText] = useState("");

  return (
    <form
      className="inject"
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
        aria-label="Username"
      />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="message, or a join command"
        aria-label="Message"
      />
      <button type="submit">Send</button>
    </form>
  );
}
