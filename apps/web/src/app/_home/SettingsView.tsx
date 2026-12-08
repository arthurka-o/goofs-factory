/**
 * What the factory knows about an account. There is no settings store yet, so this reads the
 * Twitch identity and says so, rather than showing controls that do nothing.
 */
export function SettingsView({
  displayName,
  login,
}: {
  displayName: string;
  login: string | null;
}) {
  return (
    <section className="settings">
      <div className="settings-head">
        <h1>Settings</h1>
      </div>

      <div className="settings-group">
        <h3>Account</h3>
        <dl className="settings-read">
          <div>
            <dt>Display name</dt>
            <dd>{displayName}</dd>
          </div>
          <div>
            <dt>Twitch channel</dt>
            <dd>{login ? `twitch.tv/${login}` : "Not linked"}</dd>
          </div>
        </dl>
        <p className="muted settings-note">
          These come from your Twitch account. Signing out and in again is how you change them.
        </p>
      </div>

      <div className="settings-group">
        <h3>Everything else</h3>
        <p className="muted settings-note">
          Default voice vendor, starting mode for new goofs, and deleting an account all need a
          place to live, so they are not here yet.
        </p>
      </div>
    </section>
  );
}
