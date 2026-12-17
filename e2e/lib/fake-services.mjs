import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { startFakeWsServer } from "./fake-ws.mjs";

function authString(password, salt, challenge) {
  const secret = createHash("sha256").update(password + salt).digest("base64");
  return createHash("sha256").update(secret + challenge).digest("base64");
}

export async function startFakeObs(options = {}) {
  const password = options.password ?? "obs-secret";
  const state = {
    scenes: [...(options.scenes ?? ["Scene", "Break"])],
    current_scene: options.currentScene ?? (options.scenes ?? ["Scene", "Break"])[0],
    inputs: [...(options.inputs ?? ["Microphone", "Desktop"])],
    muted: new Map(),
    volumes: new Map(),
    filters: new Map(),
    streaming: false,
    recording: false,
    items: new Map(),
  };
  const requests = [];
  const authFailures = [];
  const ws = await startFakeWsServer((client) => {
    const salt = "obs-salt";
    const challenge = "obs-challenge";
    client.send({
      op: 0,
      d: {
        obsWebSocketVersion: "5.7.6",
        rpcVersion: 1,
        authentication: { challenge, salt },
      },
    });
    client.onMessage = (message) => {
      if (!message || typeof message !== "object") return;
      if (message.op === 1) {
        const expected = authString(password, salt, challenge);
        if (message.d?.authentication !== expected) {
          authFailures.push(message.d?.authentication ?? null);
          client.close(4009, "Authentication failed");
          return;
        }
        client.send({ op: 2, d: { negotiatedRpcVersion: 1 } });
        return;
      }
      if (message.op !== 6) return;
      const requestType = message.d?.requestType;
      const requestId = message.d?.requestId;
      const data = message.d?.requestData ?? {};
      requests.push({ requestType, data });
      const reply = (responseData, ok = true, comment) => {
        client.send({
          op: 7,
          d: {
            requestType,
            requestId,
            requestStatus: ok ? { result: true, code: 100 } : { result: false, code: 204, comment: comment || "rejected" },
            responseData,
          },
        });
      };
      switch (requestType) {
        case "GetSceneList":
          reply({
            currentProgramSceneName: state.current_scene,
            scenes: state.scenes.map((sceneName) => ({ sceneName })),
          });
          break;
        case "GetCurrentProgramScene":
          reply({ currentProgramSceneName: state.current_scene, sceneName: state.current_scene });
          break;
        case "GetInputList":
          reply({ inputs: state.inputs.map((inputName) => ({ inputName })) });
          break;
        case "GetInputMute":
          reply({ inputMuted: state.muted.get(data.inputName) ?? false });
          break;
        case "GetInputVolume":
          reply({ inputVolumeMul: state.volumes.get(data.inputName) ?? 1.0 });
          break;
        case "GetStreamStatus":
          reply({ outputActive: state.streaming });
          break;
        case "GetRecordStatus":
          reply({ outputActive: state.recording });
          break;
        case "GetSourceFilter":
          reply({ filterEnabled: state.filters.get(data.sourceName + "/" + data.filterName) ?? false });
          break;
        case "SetCurrentProgramScene":
          if (!state.scenes.includes(data.sceneName)) {
            reply(null, false, "no such scene");
            return;
          }
          state.current_scene = data.sceneName;
          reply({});
          break;
        case "SetInputMute":
          if (!state.inputs.includes(data.inputName)) {
            reply(null, false, "no such input");
            return;
          }
          state.muted.set(data.inputName, Boolean(data.inputMuted));
          reply({});
          break;
        case "SetInputVolume":
          if (!state.inputs.includes(data.inputName)) {
            reply(null, false, "no such input");
            return;
          }
          state.volumes.set(data.inputName, Number(data.inputVolumeMul));
          reply({});
          break;
        case "SetSourceFilterEnabled":
          state.filters.set(data.sourceName + "/" + data.filterName, Boolean(data.filterEnabled));
          reply({});
          break;
        case "GetSceneItemEnabled":
          reply({ sceneItemEnabled: state.items.get(data.sceneName + "#" + data.sceneItemId) ?? false });
          break;
        case "SetSceneItemEnabled":
          state.items.set(data.sceneName + "#" + data.sceneItemId, Boolean(data.sceneItemEnabled));
          reply({});
          break;
        default:
          reply(null, false, "unknown request");
      }
    };
  });
  const emit = (eventType, eventData = {}, eventIntent = 0) => {
    for (const client of ws.clients) {
      client.send({ op: 5, d: { eventType, eventIntent, eventData } });
    }
  };
  return { ...ws, state, requests, authFailures, emit };
}

export async function startFakeTwitch(options = {}) {
  const clientId = options.clientId ?? "client-123";
  const accessToken = options.accessToken ?? "access-123";
  const refreshToken = options.refreshToken ?? "refresh-123";
  const userId = options.userId ?? "12345";
  const userName = options.userName ?? "streamer";
  const requests = [];
  const subscriptions = [];
  const eventSub = await startFakeWsServer((client) => {
    client.send({
      metadata: { message_id: "welcome-1", message_type: "session_welcome", message_timestamp: new Date().toISOString() },
      payload: {
        session: {
          id: "session-1",
          status: "connected",
          connected_at: new Date().toISOString(),
          keepalive_timeout_seconds: 10,
          reconnect_url: null,
        },
      },
    });
  });
  const notify = (subscription, event) => {
    for (const client of eventSub.clients) {
      client.send({
        metadata: {
          message_id: "msg-" + Math.random().toString(36).slice(2),
          message_type: "notification",
          message_timestamp: new Date().toISOString(),
        },
        payload: {
          subscription: {
            id: "sub-" + subscriptions.length,
            status: "enabled",
            type: subscription.type,
            version: subscription.version,
            condition: subscription.condition,
            transport: subscription.transport,
            cost: 0,
          },
          event,
        },
      });
    }
  };
  const eventFor = (type) => {
    switch (type) {
      case "channel.subscribe":
        return { broadcaster_user_name: userName, user_name: "viewer", tier: "1000", is_gift: false };
      case "channel.subscription.message":
        return { broadcaster_user_name: userName, user_name: "viewer", tier: "2000", cumulative_months: 3 };
      case "channel.cheer":
        return { broadcaster_user_name: userName, user_name: "viewer", bits: 500, message: "cheer", is_anonymous: false };
      case "channel.raid":
        return { from_broadcaster_user_name: "raider", to_broadcaster_user_name: userName, viewers: 25 };
      case "channel.follow":
        return { broadcaster_user_name: userName, user_name: "follower" };
      case "channel.subscription.gift":
        return { broadcaster_user_name: userName, user_name: "gifter", total: 2, tier: "1000", is_anonymous: false };
      case "channel.chat.message":
        return { broadcaster_user_name: userName, chatter_user_name: "viewer", message: { text: "!hello" } };
      case "channel.channel_points_custom_reward_redemption.add":
        return { broadcaster_user_name: userName, user_name: "viewer", reward: { title: "Hydrate" } };
      case "stream.online":
        return { broadcaster_user_name: userName };
      case "stream.offline":
        return { broadcaster_user_name: userName };
      case "channel.poll.begin":
      case "channel.poll.end":
        return { broadcaster_user_name: userName, title: "Choice?", choices: [{ title: "A" }, { title: "B" }] };
      case "channel.prediction.begin":
      case "channel.prediction.end":
        return { broadcaster_user_name: userName, title: "Winner?", outcomes: [{ title: "A" }, { title: "B" }] };
      default:
        return { broadcaster_user_name: userName };
    }
  };
  const verifyHeaders = (req) => {
    const clientHeader = req.headers["client-id"];
    const auth = req.headers.authorization || "";
    if (clientHeader !== clientId) return "wrong client id";
    if (auth !== "Bearer " + accessToken && auth !== "Bearer access-refreshed") return "wrong token";
    return null;
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const path = url.pathname;
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
      }
      requests.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
      const json = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (path === "/oauth2/token") {
        if (body?.grant_type === "refresh_token") {
          return json(200, {
            access_token: "access-refreshed",
            refresh_token: "refresh-refreshed",
            expires_in: 3600,
            scope: body.scope || "user:read:chat",
            token_type: "bearer",
          });
        }
        return json(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 3600,
          scope: "user:read:chat user:write:chat",
          token_type: "bearer",
        });
      }
      if (path === "/oauth2/device" && req.method === "POST") {
        return json(200, {
          device_code: "device-1",
          user_code: "ABCD-1234",
          verification_uri: "https://www.twitch.tv/activate",
          expires_in: 1800,
          interval: 1,
        });
      }
      const denied = verifyHeaders(req);
      if (denied) return json(401, { error: "Unauthorized", status: 401, message: denied });
      if (path === "/helix/users") {
        return json(200, { data: [{ id: userId, login: userName, display_name: userName }] });
      }
      if (path === "/helix/streams") {
        return json(200, { data: [] });
      }
      if (path === "/helix/eventsub/subscriptions" && req.method === "POST") {
        const subscription = body || {};
        subscriptions.push(subscription);
        notify(subscription, eventFor(subscription.type));
        return json(202, { data: [{ id: "sub-" + subscriptions.length, status: "enabled", type: subscription.type, version: subscription.version, condition: subscription.condition, transport: subscription.transport }] });
      }
      if (path === "/helix/chat/messages" && req.method === "POST") {
        return json(200, { data: [{ message_id: "msg-chat-1", is_sent: true }] });
      }
      return json(404, { error: "Not Found", status: 404, message: "not a fake twitch path" });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  const base = "http://127.0.0.1:" + port;
  return {
    port,
    clientId,
    accessToken,
    oauthUrl: base + "/oauth2",
    helixUrl: base + "/helix",
    eventSubUrl: eventSub.url + "/ws",
    requests,
    subscriptions,
    eventSub,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await eventSub.close();
    },
  };
}
