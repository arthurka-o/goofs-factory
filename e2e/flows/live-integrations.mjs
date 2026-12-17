import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { startFakeObs, startFakeTwitch } from "../lib/fake-services.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export default async function run() {
  const obs = await startFakeObs({ password: "obs-secret" });
  const twitch = await startFakeTwitch({ clientId: "client-123", accessToken: "access-123" });
  const profile = mkdtempSync(join(tmpdir(), "goofs-live-"));
  const workspace = join(profile, "workspace");
  const desktop = await startDesktop({
    testMode: false,
    profile,
    port: await freePort(),
    env: {
      GOOFS_WORKSPACE: workspace,
      GOOFS_FILE_SECRETS: "1",
      GOOFS_TWITCH_CLIENT_ID: twitch.clientId,
      GOOFS_TWITCH_OAUTH_URL: twitch.oauthUrl,
      GOOFS_TWITCH_HELIX_URL: twitch.helixUrl,
      GOOFS_TWITCH_EVENTSUB_URL: twitch.eventSubUrl,
    },
  });
  try {
    const scopes = await desktop.rpc("twitch.scopes", {});
    const allScopes = scopes.all;

    const obsConnected = await desktop.rpc("obs.connect", {
      url: obs.url,
      password: "obs-secret",
      writeMode: "Live",
    });
    assert(obsConnected.connected === true && obsConnected.online === true, "live OBS connects with a password");
    assertEqual(obsConnected.state.scenes, ["Scene", "Break"], "live OBS reads the scene list over obs-websocket");
    assertEqual(obsConnected.state.current_scene, "Scene", "live OBS reads the current scene");
    assertEqual(obsConnected.state.inputs, ["Microphone", "Desktop"], "live OBS reads the inputs");
    assertEqual(obs.authFailures.length, 0, "live OBS authenticates with the obs-websocket challenge");
    assert(obs.requests.some((request) => request.requestType === "GetSceneList"), "live OBS sends allowlisted requests");
    const obsStatus = await desktop.rpc("obs.status", {});
    assert(obsStatus.online === true && obsStatus.state.scenes.length === 2, "live OBS status reports the connected studio");
    const switched = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(switched.result === "Applied" && obs.state.current_scene === "Break", "live OBS write switches the real scene");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Break", "live OBS read sees the switched scene");
    const reverted = await desktop.rpc("obs.revert", {});
    assert(reverted.reverted === true && reverted.result === "Applied" && obs.state.current_scene === "Scene", "live OBS revert restores the scene");
    const reconnected = await desktop.rpc("obs.connect", { url: obs.url, writeMode: "Live" });
    assert(reconnected.connected === true && reconnected.state.current_scene === "Scene", "live OBS reconnects with the stored password");

    await desktop.rpc("instances.create", { goofId: "sub-goal-tracker", id: "sg" });
    await desktop.rpc("instances.start", { instanceId: "sg" });
    const connected = await desktop.rpc("twitch.connect", {
      clientId: twitch.clientId,
      identity: "streamer",
      token: twitch.accessToken,
      refreshToken: twitch.refreshToken,
      scopes: allScopes,
    });
    assert(connected.scopes && connected.scopes.all.length > 0, "live Twitch accepts the token and identity");
    await waitFor(async () => {
      const status = await desktop.rpc("twitch.status", {});
      return status.connected === true;
    }, { timeout: 8000, label: "live Twitch status connected" });
    await waitFor(() => twitch.eventSub.clients.size > 0, { timeout: 8000, label: "EventSub websocket connected" });
    assert(twitch.subscriptions.length > 0, "live Twitch creates EventSub subscriptions over Helix");
    const types = twitch.subscriptions.map((subscription) => subscription.type);
    assert(types.includes("channel.subscribe") && types.includes("channel.cheer"), "live Twitch subscribes to the requested event kinds");
    const helixHits = twitch.requests.filter((request) => request.path.startsWith("/helix/"));
    assert(helixHits.length > 0, "live Twitch calls Helix");
    assert(helixHits.every((hit) => hit.headers["client-id"] === twitch.clientId), "live Twitch sends the configured client id");
    assert(helixHits.every((hit) => (hit.headers.authorization || "").startsWith("Bearer ")), "live Twitch sends the bearer token");
    await waitFor(async () => {
      const sg = await desktop.rpc("instances.state", { instanceId: "sg" });
      const kinds = (sg.state.events || []).map((event) => event.kind);
      return kinds.includes("subscription") && kinds.includes("cheer") ? sg : null;
    }, { timeout: 8000, label: "live EventSub notifications reach the goof" });
    const sgState = await desktop.rpc("instances.state", { instanceId: "sg" });
    assert(sgState.state.supporters.includes("viewer"), "live Twitch event payloads carry the user name");
    const tick = await desktop.rpc("instances.event", { instanceId: "sg", event: { type: "tick", payload: {} } });
    assert(JSON.stringify(tick.effects).includes("twitch.events.read"), "live Twitch events.read binding settles");

    const fixtureSource = join(repoRoot, "e2e", "fixtures", "outward-denied");
    const fixtureDest = join(desktop.profile, "workspace", "goofs", "outward-denied");
    mkdirSync(fixtureDest, { recursive: true });
    cpSync(fixtureSource, fixtureDest, { recursive: true });
    const manifestPath = join(fixtureDest, "goof.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.permissions = [{ action: "obs.scene.switch", resource: "obs/scene/*", effect: "allow" }];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const validation = await desktop.rpc("goofs.validate", { goofId: "outward-denied" });
    assert(validation.ok === true, "the live OBS fixture validates");
    await desktop.rpc("instances.create", { goofId: "outward-denied", id: "live-obs" });
    await desktop.rpc("instances.start", { instanceId: "live-obs" });
    const journalBefore = (await desktop.rpc("obs.status", {})).journal.length;
    const result = await desktop.rpc("instances.event", {
      instanceId: "live-obs",
      event: { type: "custom", name: "obs", payload: {} },
    });
    assert(result.state.mode === "obs" && result.state.denied === false && result.state.error === "", "live OBS scene switch succeeds through the goof binding");
    assertEqual(obs.state.current_scene, "Break", "the live goof binding switched OBS");
    assert((await desktop.rpc("obs.status", {})).journal.length > journalBefore, "the live goof OBS write enters the revert journal");
  } finally {
    await desktop.close();
    await obs.close();
    await twitch.close();
  }
}
