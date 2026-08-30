import { mockTokenBalance, type StreamerUsage } from "@/lib/usage";

/**
 * Plan and usage. The **balance bar is a mock** — there is no billing period, no token
 * denomination and no subscription (`docs/Business Model.md` open questions), and a real
 * currency figure here would be believed. Everything below the bar is real: raw counts
 * straight off `goof_usage_events`, the same units vendors bill on.
 */
function fmt(n: number): string {
  return n.toLocaleString();
}

export function UsagePanel({ usage, goofCount }: { usage: StreamerUsage; goofCount: number }) {
  const balance = mockTokenBalance(usage);

  return (
    <section className="usage">
      <div className="usage-head">
        <h2>Plan &amp; usage</h2>
        <span className="tag-mock">preview</span>
      </div>

      <div className="usage-plan">
        <div className="usage-plan-row">
          <span>
            <strong>Free plan</strong> · {goofCount} goof{goofCount === 1 ? "" : "s"} installed
          </span>
          <button type="button" className="btn-quiet" disabled>
            Manage plan
          </button>
        </div>
        <div className="meter" aria-hidden>
          <span style={{ width: `${balance.pct}%` }} />
        </div>
        <p className="muted">
          {fmt(balance.left)} of {fmt(balance.allowance)} goof tokens left this month{" "}
          <span className="muted">— placeholder, not billed</span>
        </p>
      </div>

      <dl className="usage-real">
        <div>
          <dt>Generation</dt>
          <dd>
            {fmt(usage.generationCalls)} model call{usage.generationCalls === 1 ? "" : "s"} ·{" "}
            {fmt(usage.llm.inputTokens)} in / {fmt(usage.llm.outputTokens)} out
          </dd>
        </div>
        <div>
          <dt>Speech</dt>
          <dd>
            {fmt(usage.tts.characters)} characters over {fmt(usage.tts.calls)} line
            {usage.tts.calls === 1 ? "" : "s"}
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
