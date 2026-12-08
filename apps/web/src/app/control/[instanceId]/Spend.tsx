"use client";

import type { InstanceUsage } from "@goofs/types";

/* Counts are raw quantities, not money — conversion rates are undefined and a placeholder currency figure would be believed. */
export function SpendTally({ usage }: { usage: InstanceUsage }) {
  if (usage.tts.calls === 0 && usage.llm.calls === 0) return null;

  const parts: string[] = [];
  if (usage.tts.calls > 0) parts.push(`${compact(usage.tts.characters)} ch`);
  if (usage.llm.calls > 0)
    parts.push(`${compact(usage.llm.inputTokens + usage.llm.outputTokens)} tok`);

  return (
    <span
      className="spend-chip"
      title={`Metered spend — ${parts.join(", ")} via ${usage.providers.join(
        ", "
      )}. Full breakdown in Ready.`}
    >
      {parts.join(" · ")}
    </span>
  );
}

export function Spend({ usage }: { usage: InstanceUsage }) {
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

function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

function plural(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}
