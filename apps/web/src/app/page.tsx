/**
 * Placeholder landing page. The real surface here is the control panel, which is
 * goof-instance-aware and lands in M3 — v1's `/control/{streamerId}` route was deleted with
 * the rest of the streamer-keyed model, so redirecting to it would only produce a 404.
 */
export default function Home() {
  return (
    <main style={{ padding: "3rem", maxWidth: "40rem" }}>
      <h1>Goofs Factory</h1>
      <p>
        The runtime is the live surface right now. The control panel and overlay host arrive
        in M3.
      </p>
      <p>
        <a href="/api/twitch/connect">Connect Twitch</a> — required only to run a goof against
        real chat. Dry-mode needs no credentials.
      </p>
    </main>
  );
}
