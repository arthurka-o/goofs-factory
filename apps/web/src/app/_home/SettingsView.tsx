/**
 * MOCK. None of this is wired — there is no per-streamer settings store beyond the Twitch
 * identity on the `streamers` row. It stands in for what the account will eventually hold.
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
        <h2>Settings</h2>
        <span className="tag-mock">not wired up</span>
      </div>

      <div className="settings-group">
        <h3>Account</h3>
        <label className="settings-row">
          <span>Display name</span>
          <input defaultValue={displayName} disabled />
        </label>
        <label className="settings-row">
          <span>Twitch channel</span>
          <input defaultValue={login ? `twitch.tv/${login}` : "—"} disabled />
        </label>
      </div>

      <div className="settings-group">
        <h3>Defaults for new goofs</h3>
        <label className="settings-row">
          <span>Default voice vendor</span>
          <select disabled>
            <option>Azure</option>
          </select>
        </label>
        <label className="settings-row">
          <span>Start goofs in rehearsal mode</span>
          <input type="checkbox" defaultChecked disabled />
        </label>
      </div>

      <div className="settings-group">
        <h3>Danger zone</h3>
        <button type="button" className="danger" disabled>
          Delete account and all goofs
        </button>
      </div>
    </section>
  );
}
