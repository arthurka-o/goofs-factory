"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatMessage } from "@goofs/goof-sdk";
import type { InstanceSnapshot } from "@goofs/types";
import { currentTheme, THEME_CHANGE, type Theme } from "@/lib/theme";

export function ChatHead({
  pool,
  children,
}: {
  pool: InstanceSnapshot["state"]["pool"];
  children?: ReactNode;
}) {
  const commands = Object.keys(pool);

  return (
    <div className="tc-head">
      <span>Stream Chat</span>
      <span className="tc-head-side">
        {commands.length > 0 ? (
          <span className="tc-pool">
            {Object.entries(pool).map(([command, viewers]) => (
              <span className="tc-pool-chip" key={command}>
                <code>{command}</code> {viewers.length}
              </span>
            ))}
          </span>
        ) : null}
        {children}
      </span>
    </div>
  );
}

export function ChatFeed({
  messages,
  empty,
  active = true,
}: {
  messages: ChatMessage[];
  empty: string;
  /** A feed that was hidden while its column was off has no box to measure; re-pin when it returns. */
  active?: boolean;
}) {
  const feedRef = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the bottom of the feed, so new messages do not yank them down. */
  const [pinned, setPinned] = useState(true);
  /** Name colours have a bright set for the dark surface and a darker one for the light surface. */
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    setTheme(currentTheme());
    const onChange = () => setTheme(currentTheme());
    window.addEventListener(THEME_CHANGE, onChange);
    return () => window.removeEventListener(THEME_CHANGE, onChange);
  }, []);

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
    if (!feed || !active) return;
    feed.scrollTop = feed.scrollHeight;
    setPinned(true);
  }, [active, messages, pinned]);

  const jumpToLatest = () => {
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
    setPinned(true);
  };

  return (
    <div className="tc-feed-wrap">
      <div
        className="tc-feed"
        ref={feedRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
      >
        {messages.length === 0 ? (
          <p className="tc-empty">{empty}</p>
        ) : (
          messages.map((m) => (
            <div className="tc-line" key={m.id}>
              <span className="tc-name" style={{ color: nameColor(m.userLogin, theme) }}>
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
  );
}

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

/** The same twelve hues, darkened for the light surface, where the bright ones would not hold up. */
const NAME_COLORS_LIGHT = [
  "#da2323",
  "#b6531e",
  "#8e6a17",
  "#567b17",
  "#1f8122",
  "#167f63",
  "#177b8b",
  "#1e74b8",
  "#7955e3",
  "#ae2edd",
  "#d52362",
  "#d9233a",
];

function nameColor(login: string, theme: Theme): string {
  let hash = 0;
  for (let i = 0; i < login.length; i++) hash = (hash * 31 + login.charCodeAt(i)) | 0;
  const palette = theme === "light" ? NAME_COLORS_LIGHT : NAME_COLORS;
  return palette[Math.abs(hash) % palette.length];
}
