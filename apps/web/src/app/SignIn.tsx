/** Twitch OAuth is the only sign-in; the same grant authorizes chat. */

/** What went wrong, in the streamer's words. The code is all the page is given. */
const MESSAGES: Record<string, string> = {
  "not-configured": "Twitch sign-in is not set up on this server yet.",
  stale: "That sign-in link went stale. Start again.",
  declined: "Twitch did not hand over an account. Start again.",
  failed: "Twitch did not answer. Start again.",
};

export function SignIn({ error }: { error?: string }) {
  const message = error ? MESSAGES[error] : undefined;

  return (
    <main className="signin">
      <header className="signin-top">
        <span className="signin-mark">
          <img className="brand-mark" src="/goof-mark.svg" alt="" />
          <span>Goofs Factory</span>
        </span>
        <span className="signin-status">Stream tools</span>
      </header>

      <div className="signin-panel">
        <h1>Small interactive bits, built for your chat.</h1>
        <p className="signin-sub">
          Describe a goof, run it from one panel, and drop it into OBS as a browser source.
        </p>
        {message ? (
          <p className="signin-error" role="alert">
            {message}
          </p>
        ) : null}
        <a className="signin-btn" href="/api/auth/twitch/start">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z" />
          </svg>
          {message ? "Try again" : "Sign in with Twitch"}
        </a>
        <p className="signin-note">Twitch is the only sign-in. The same grant connects chat.</p>
      </div>
    </main>
  );
}
