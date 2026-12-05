import {
  hoursUntilReset,
  type StreamerUsage,
  type DailyStreamerUsage,
} from "@/lib/usage";
import { env } from "@/lib/env";

/**
 * Plan and usage. Raw numbers — vendor-billed units straight off `goof_usage_events`.
 *
 * **Important distinction:** everything here is raw spend (LLM tokens, TTS characters) — NOT
 * "Goof tokens". Goof tokens are the future credit/monetization unit that will aggregate
 * across vendors and integrations; they will live in the topbar pill, not here. Until that
 * exists, this panel shows what the streamer is actually spending, and the limiter's daily
 * cap tells them what they will hit. The numbers are honest because they are not pretending
 * to be currency.
 */
function fmt(n: number): string {
  return n.toLocaleString();
}

function pct(spent: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
}

export function UsagePanel({
  streamerId,
  usage,
  daily,
  assetBytes,
  goofCount,
}: {
  streamerId: string;
  usage: StreamerUsage;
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
        <h2>Plan &amp; usage</h2>
        <span className="tag-mock">closed beta</span>
      </div>

      <div className="usage-plan">
        <div className="usage-plan-row">
          <span>
            <strong>Free plan</strong> · {goofCount} goof{goofCount === 1 ? "" : "s"} installed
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
              Resets as your oldest call in the last 24h ages out
              {resetHours < 24 ? ` (in ~${resetHours}h)` : ""}
            </p>
          </div>

          <div className="usage-meter">
            <div className="usage-meter-row">
              <span>
                <strong>Asset storage</strong>
              </span>
              <span className="muted">
                {fmt(assetBytes / 1024 / 1024)} MB / {fmt(assetCap / 1024 / 1024)} MB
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