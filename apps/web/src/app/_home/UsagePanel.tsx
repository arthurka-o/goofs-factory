import type { InstanceUsage } from "@goofs/types";
import {
  hoursUntilReset,
  type DailyStreamerUsage,
} from "@/lib/usage";
import { env } from "@/lib/env";
import { fmt, formatBytes, pct } from "@/lib/format";

/**
 * Numbers are raw vendor-billed spend (LLM tokens, TTS characters), not Goof tokens.
 * Goof tokens are a future credit unit for the topbar pill; the daily cap applies to raw tokens.
 */
export function UsagePanel({
  streamerId,
  usage,
  daily,
  assetBytes,
  goofCount,
}: {
  streamerId: string;
  usage: InstanceUsage;
  daily: DailyStreamerUsage;
  assetBytes: number;
  goofCount: number;
}) {
  const tokenCap = env.tokensPerUserPerDay;
  const tokenPct = pct(daily.tokens, tokenCap);
  const assetCap = env.assetQuotaPerUserBytes;
  const assetPct = pct(assetBytes, assetCap);
  const resetHours = hoursUntilReset(streamerId);

  return (
    <section className="usage">
      <div className="usage-head">
        <h1>Plan &amp; usage</h1>
      </div>

      <div className="usage-plan">
        <div className="usage-plan-row">
          <span>
            <strong>{goofCount} goof{goofCount === 1 ? "" : "s"}</strong> installed
          </span>
        </div>

        <div className="usage-meters">
          <div className="usage-meter">
            <div className="usage-meter-row">
              <span>
                <strong>Tokens today</strong>
              </span>
              <span className="muted">
                {fmt(daily.tokens)} / {fmt(tokenCap)}
              </span>
            </div>
            <div className="meter" aria-hidden>
              <span style={{ width: `${tokenPct}%` }} />
            </div>
            <p className="muted">
              {daily.calls === 0
                ? "Nothing has been metered yet, so nothing is counting down."
                : `Resets as your oldest call in the last 24h ages out${
                    resetHours < 24 ? ` (in ~${resetHours}h)` : ""
                  }`}
            </p>
          </div>

          <div className="usage-meter">
            <div className="usage-meter-row">
              <span>
                <strong>Asset storage</strong>
              </span>
              <span className="muted">
                {formatBytes(assetBytes)} / {formatBytes(assetCap)}
              </span>
            </div>
            <div className="meter" aria-hidden>
              <span style={{ width: `${assetPct}%` }} />
            </div>
            <p className="muted">Uploads you have saved across your goofs</p>
          </div>
        </div>
      </div>

      <dl className="usage-real">
        <div>
          <dt>Today</dt>
          <dd>
            {fmt(daily.calls)} metered call{daily.calls === 1 ? "" : "s"} ·{" "}
            {fmt(daily.ttsCharacters)} TTS characters
          </dd>
        </div>
        <div>
          <dt>All time</dt>
          <dd>
            {fmt(usage.llm.inputTokens + usage.llm.outputTokens)} total LLM tokens ·{" "}
            {fmt(usage.tts.characters)} TTS characters
          </dd>
        </div>
        <div>
          <dt>Vendors</dt>
          <dd>{usage.providers.length ? usage.providers.join(", ") : "none yet"}</dd>
        </div>
      </dl>
    </section>
  );
}