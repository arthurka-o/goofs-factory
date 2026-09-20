import { requireAdmin } from "@/lib/admin";
import { adminStreamerRows, dailyPlatformTokens, platformDailyHistory } from "@/lib/usage";
import { platformStorage } from "@/lib/storage";
import { env } from "@/lib/env";
import { Sparkline } from "./Sparkline";

/**
 * The admin's view of the closed beta — one screen with everything Arthur needs to know the
 * platform is healthy: who is using it, how much, and whether anything is about to hit a cap.
 *
 * Gates behind `requireAdmin`, which redirects anyone whose Twitch login doesn't match
 * `ADMIN_TWITCH_LOGIN`. The page is a server component; numbers come from the same queries
 * the rate limit reads from, so what the admin sees is what the limiter enforces.
 */
export const dynamic = "force-dynamic";

function fmt(n: number): string {
  return n.toLocaleString();
}

function pct(spent: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export default async function AdminUsagePage() {
  await requireAdmin();

  const platformTokens = dailyPlatformTokens();
  const storage = await platformStorage();
  const rows = adminStreamerRows();
  const history = platformDailyHistory(7);
  const totalDailyFromRows = rows.reduce((sum, r) => sum + r.dailyTokens, 0);

  const tokenPct = pct(platformTokens, env.tokensTotalPerDay);

  return (
    <div className="admin">
      <header className="admin-head">
        <h1>Beta usage</h1>
        <p className="muted">One streamer — you. Rolling 24h windows.</p>
      </header>

      <section className="admin-cards">
        <article className={`admin-card ${tokenPct >= 80 ? "warn" : ""}`}>
          <h2>Tokens / day</h2>
          <p className="admin-card-big">
            {fmt(platformTokens)}
            <span className="muted"> / {fmt(env.tokensTotalPerDay)}</span>
          </p>
          <div className="meter" aria-hidden>
            <span style={{ width: `${tokenPct}%` }} />
          </div>
          <p className="muted">
            Per-user cap: {fmt(env.tokensPerUserPerDay)} · sum across all streamers:{" "}
            {fmt(totalDailyFromRows)}
          </p>
        </article>

        <article className={`admin-card ${storage.pct >= 80 ? "warn" : ""}`}>
          <h2>Storage</h2>
          <p className="admin-card-big">
            {formatBytes(storage.totalBytes)}
            <span className="muted"> / {formatBytes(storage.capBytes)}</span>
          </p>
          <div className="meter" aria-hidden>
            <span style={{ width: `${storage.pct}%` }} />
          </div>
          <p className="muted">
            {formatBytes(storage.assetsBytes)} assets · {formatBytes(storage.ttsBytes)} TTS cache
          </p>
        </article>

        <article className="admin-card">
          <h2>Streamers</h2>
          <p className="admin-card-big">{rows.length}</p>
          <p className="muted">
            {rows.filter((r) => r.dailyTokens > 0).length} active today ·{" "}
            {rows.filter((r) => r.assetBytes > 0).length} with assets
          </p>
        </article>
      </section>

      <section className="admin-section">
        <h2>Last 7 days</h2>
        <Sparkline points={history.map((p) => ({ label: p.date.slice(5), value: p.tokens }))} />
      </section>

      <section className="admin-section">
        <h2>Per streamer</h2>
        <table className="admin-table">
          <thead>
            <tr>
              <th>Streamer</th>
              <th className="num">Today</th>
              <th className="num">All time</th>
              <th className="num">Assets</th>
              <th>Last active</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="muted">
                  No streamers yet.
                </td>
              </tr>
            ) : (
              rows.map((r) => {
                const userPct = pct(r.dailyTokens, env.tokensPerUserPerDay);
                return (
                  <tr key={r.streamerId}>
                    <td>
                      <strong>{r.displayName || r.login}</strong>
                      {r.login && r.displayName && r.displayName !== r.login ? (
                        <span className="muted"> · {r.login}</span>
                      ) : null}
                    </td>
                    <td className={userPct >= 80 ? "num warn" : "num"}>
                      {fmt(r.dailyTokens)}
                      <span className="muted"> / {fmt(env.tokensPerUserPerDay)}</span>
                    </td>
                    <td className="num">{fmt(r.lifetimeTokens)}</td>
                    <td className="num">{formatBytes(r.assetBytes)}</td>
                    <td className="muted">
                      {r.lastActiveAt
                        ? new Date(r.lastActiveAt).toLocaleString()
                        : "never"}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}