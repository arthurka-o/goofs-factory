/**
 * The whole of the logged-out experience: what this is, and the one way in.
 *
 * Twitch OAuth is the only sign-in, and the same grant authorizes chat — so there is nothing
 * to choose here and no form to fill. Marketing copy is a later job; this is the minimum that
 * is not a dead end.
 */
export function SignIn() {
  return (
    <main className="signin">
      <div className="signin-card">
        <h1>Goofs Factory</h1>
        <p className="muted">
          Describe an interactive stream segment in plain language — the overlay, the logic and
          the control-panel buttons get built together.
        </p>
        <a className="signin-btn" href="/api/auth/twitch/start">
          Sign in with Twitch
        </a>
        <p className="muted signin-fine">
          Signing in also authorizes chat access, so a goof can read and post in your channel.
        </p>
      </div>
    </main>
  );
}
