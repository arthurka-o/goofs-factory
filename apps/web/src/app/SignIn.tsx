/**
 * The whole of the logged-out experience: the name and the one way in.
 *
 * Twitch OAuth is the only sign-in, and the same grant authorizes chat — so there is nothing
 * to choose here and no form to fill.
 */
export function SignIn() {
  return (
    <main className="signin">
      <div className="signin-card">
        <h1>Goofs Factory</h1>
        <a className="signin-btn" href="/api/auth/twitch/start">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z" />
          </svg>
          Sign in with Twitch
        </a>
      </div>
    </main>
  );
}
