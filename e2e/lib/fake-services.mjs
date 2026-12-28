import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { startFakeWsServer } from "./fake-ws.mjs";

function authString(password, salt, challenge) {
  const secret = createHash("sha256").update(password + salt).digest("base64");
  return createHash("sha256").update(secret + challenge).digest("base64");
}

const OBS_TRANSFORM = {
  positionX: 0,
  positionY: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  alignment: 5,
  boundsType: "OBS_BOUNDS_NONE",
  boundsAlignment: 0,
  boundsWidth: 0,
  boundsHeight: 0,
  cropLeft: 0,
  cropRight: 0,
  cropTop: 0,
  cropBottom: 0,
  sourceWidth: 1920,
  sourceHeight: 1080,
  width: 1920,
  height: 1080,
};

function obsTransform(transform = {}) {
  return { ...OBS_TRANSFORM, ...transform };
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
    streaming: options.streaming ?? false,
    stopStreams: 0,
    recording: false,
    items: new Map(),
    sceneItems: new Map(),
    inputSettings: new Map(),
    video: {
      baseWidth: 1920,
      baseHeight: 1080,
      outputWidth: 1920,
      outputHeight: 1080,
      fpsNumerator: 60,
      fpsDenominator: 1,
      ...(options.video ?? {}),
    },
    nextSceneItemId: 100,
  };
  for (const inputName of state.inputs) {
    state.inputSettings.set(inputName, {
      inputKind: inputName === "Microphone" ? "audio_input_capture" : "monitor_capture",
      inputSettings: {},
    });
  }
  for (const [sceneName, entries] of Object.entries(options.sceneItems ?? {})) {
    const items = entries.map((entry, index) => {
      const sceneItemId = entry.sceneItemId ?? index + 1;
      state.nextSceneItemId = Math.max(state.nextSceneItemId, sceneItemId + 1);
      if (!state.inputs.includes(entry.sourceName)) state.inputs.push(entry.sourceName);
      state.inputSettings.set(entry.sourceName, {
        inputKind: entry.inputKind ?? "browser_source",
        inputSettings: { ...(entry.inputSettings ?? {}) },
      });
      return {
        sceneItemId,
        sceneItemIndex: entry.sceneItemIndex ?? index,
        sourceName: entry.sourceName,
        sourceUuid: entry.sourceUuid ?? "source-uuid-" + sceneItemId,
        sceneItemEnabled: entry.sceneItemEnabled ?? true,
        inputKind: entry.inputKind ?? "browser_source",
        sceneItemTransform: obsTransform(entry.sceneItemTransform),
      };
    });
    items.sort((left, right) => left.sceneItemIndex - right.sceneItemIndex);
    items.forEach((entry, index) => {
      entry.sceneItemIndex = index;
      state.items.set(sceneName + "#" + entry.sceneItemId, entry.sceneItemEnabled);
    });
    state.sceneItems.set(sceneName, items);
  }
  const findSceneItem = (sceneName, sceneItemId) =>
    (state.sceneItems.get(sceneName) ?? []).find((entry) => entry.sceneItemId === sceneItemId);
  const updateSceneItem = (sceneName, sceneItemId, patch = {}, transform = {}) => {
    const item = findSceneItem(sceneName, sceneItemId);
    if (!item) return null;
    Object.assign(item, patch);
    Object.assign(item.sceneItemTransform, transform);
    if ("sceneItemEnabled" in patch) {
      state.items.set(sceneName + "#" + sceneItemId, Boolean(patch.sceneItemEnabled));
    }
    return item;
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
          reply({
            inputs: state.inputs.map((inputName) => {
              const meta = state.inputSettings.get(inputName);
              const inputKind = meta?.inputKind ?? "unknown";
              return { inputName, inputKind, unversionedInputKind: inputKind };
            }),
          });
          break;
        case "GetVideoSettings":
          reply({ ...state.video });
          break;
        case "GetInputSettings": {
          const meta = state.inputSettings.get(data.inputName);
          if (!meta) {
            reply(null, false, "no such input");
            break;
          }
          reply({ inputKind: meta.inputKind, inputSettings: { ...meta.inputSettings } });
          break;
        }
        case "GetSceneItemList": {
          const items = state.sceneItems.get(data.sceneName);
          if (!items) {
            reply(null, false, "no such scene");
            break;
          }
          reply({
            sceneItems: items.map((item) => ({
              ...item,
              sceneItemTransform: { ...item.sceneItemTransform },
            })),
          });
          break;
        }
        case "CreateInput": {
          const items = state.sceneItems.get(data.sceneName);
          if (!items) {
            reply(null, false, "no such scene");
            break;
          }
          if (state.inputSettings.has(data.inputName)) {
            reply(null, false, "an input with that name already exists");
            break;
          }
          const sceneItemId = state.nextSceneItemId++;
          const inputSettings = { ...(data.inputSettings ?? {}) };
          state.inputSettings.set(data.inputName, { inputKind: data.inputKind, inputSettings });
          state.inputs.push(data.inputName);
          const item = {
            sceneItemId,
            sceneItemIndex: items.length,
            sourceName: data.inputName,
            sourceUuid: "input-uuid-" + sceneItemId,
            sceneItemEnabled: data.sceneItemEnabled !== false,
            inputKind: data.inputKind,
            sceneItemTransform: obsTransform(),
          };
          items.push(item);
          state.items.set(data.sceneName + "#" + sceneItemId, item.sceneItemEnabled);
          reply({ inputUuid: item.sourceUuid, sceneItemId });
          break;
        }
        case "SetSceneItemTransform": {
          const item = findSceneItem(data.sceneName, data.sceneItemId);
          if (!item) {
            reply(null, false, "no such scene item");
            break;
          }
          item.sceneItemTransform = { ...item.sceneItemTransform, ...(data.sceneItemTransform ?? {}) };
          reply({});
          break;
        }
        case "SetSceneItemIndex": {
          const items = state.sceneItems.get(data.sceneName);
          const current = (items ?? []).findIndex((entry) => entry.sceneItemId === data.sceneItemId);
          if (!items || current < 0) {
            reply(null, false, "no such scene item");
            break;
          }
          const [item] = items.splice(current, 1);
          const index = Math.max(0, Math.min(Number(data.sceneItemIndex) || 0, items.length));
          items.splice(index, 0, item);
          items.forEach((entry, position) => {
            entry.sceneItemIndex = position;
          });
          reply({});
          break;
        }
        case "GetInputMute":
          reply({ inputMuted: state.muted.get(data.inputName) ?? false });
          break;
        case "GetInputVolume":
          reply({ inputVolumeMul: state.volumes.get(data.inputName) ?? 1.0 });
          break;
        case "GetStreamStatus":
          reply({ outputActive: state.streaming });
          break;
        case "StopStream":
          if (!state.streaming) {
            reply(null, false, "the stream is not active");
            break;
          }
          state.streaming = false;
          state.stopStreams += 1;
          reply({});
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
        case "GetSceneItemEnabled": {
          const item = findSceneItem(data.sceneName, data.sceneItemId);
          reply({
            sceneItemEnabled: item
              ? item.sceneItemEnabled
              : (state.items.get(data.sceneName + "#" + data.sceneItemId) ?? false),
          });
          break;
        }
        case "SetSceneItemEnabled": {
          const item = findSceneItem(data.sceneName, data.sceneItemId);
          if (item) item.sceneItemEnabled = Boolean(data.sceneItemEnabled);
          state.items.set(data.sceneName + "#" + data.sceneItemId, Boolean(data.sceneItemEnabled));
          reply({});
          break;
        }
        default:
          reply(null, false, "unknown request");
      }
    };
  }, options.port);
  const emit = (eventType, eventData = {}, eventIntent = 0) => {
    for (const client of ws.clients) {
      client.send({ op: 5, d: { eventType, eventIntent, eventData } });
    }
  };
  return { ...ws, state, requests, authFailures, emit, findSceneItem, updateSceneItem };
}

export async function startFakeTwitch(options = {}) {
  const clientId = options.clientId ?? "client-123";
  const accessToken = options.accessToken ?? "access-123";
  const refreshToken = options.refreshToken ?? "refresh-123";
  const userId = options.userId ?? "12345";
  const userName = options.userName ?? "streamer";
  const scopeString =
    options.scopes ??
    "user:write:chat user:read:chat channel:read:subscriptions bits:read channel:read:redemptions moderator:read:followers channel:read:polls channel:manage:polls channel:read:predictions channel:manage:predictions channel:manage:redemptions";
  const requests = [];
  const subscriptions = [];
  const polls = [];
  const predictions = [];
  const rewards = [
    { id: "reward-1", title: "Hydrate", prompt: "Drink water", cost: 100, is_enabled: true, is_paused: false, is_user_input_required: false, background_color: "#00AA00" },
  ];
  const redemptions = [
    { id: "redemption-1", broadcaster_name: userName, user_login: "viewer", user_name: "viewer", reward: { id: "reward-1", title: "Hydrate", cost: 100 }, status: "UNFULFILLED", redeemed_at: new Date().toISOString() },
  ];
  const pendingDeviceCodes = new Set();
  let wsConnections = 0;
  let subscriptionCount = 0;
  let eventSubUrl = "";
  const eventSub = await startFakeWsServer((client) => {
    wsConnections += 1;
    client.send({
      metadata: { message_id: "welcome-" + wsConnections, message_type: "session_welcome", message_timestamp: new Date().toISOString() },
      payload: {
        session: {
          id: "session-" + wsConnections,
          status: "connected",
          connected_at: new Date().toISOString(),
          keepalive_timeout_seconds: 10,
          reconnect_url: null,
        },
      },
    });
  });
  eventSubUrl = eventSub.url + "/ws";
  const notify = (subscription, event, messageId) => {
    for (const client of eventSub.clients) {
      client.send({
        metadata: {
          message_id: messageId ?? "msg-" + Math.random().toString(36).slice(2),
          message_type: "notification",
          message_timestamp: new Date().toISOString(),
        },
        payload: {
          subscription: {
            id: "sub-" + subscriptions.length,
            status: "enabled",
            type: subscription.type,
            version: subscription.version ?? "2",
            condition: subscription.condition ?? {},
            transport: subscription.transport ?? { method: "websocket", session_id: "session-1" },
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
    if (auth !== "Bearer " + accessToken && auth !== "Bearer access-refreshed" && auth !== "Bearer loopback-token" && auth !== "Bearer device-token") return "wrong token";
    return null;
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", async () => {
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
      if (path === "/oauth2/validate" && ["Bearer device-token", "Bearer loopback-token"].includes(req.headers.authorization)) {
        return json(200, { client_id: clientId, user_id: userId, login: userName, expires_in: 3600 });
      }
      if (path === "/oauth2/token") {
        if (body?.grant_type === "refresh_token") {
          return json(200, {
            access_token: "access-refreshed",
            refresh_token: "refresh-refreshed",
            expires_in: 3600,
            scope: body.scope || scopeString,
            token_type: "bearer",
          });
        }
        if (String(body?.grant_type || "").includes("device_code")) {
          if (!pendingDeviceCodes.has(body.device_code)) {
            pendingDeviceCodes.add(body.device_code);
            return json(400, { status: 400, message: "authorization_pending", error: "authorization_pending" });
          }
          return json(200, {
            access_token: "device-token",
            refresh_token: "device-refresh",
            expires_in: 3600,
            scope: scopeString,
            token_type: "bearer",
          });
        }
        if (body?.grant_type === "authorization_code") {
          if (!body.code || !body.code_verifier) {
            return json(400, { status: 400, message: "invalid_request" });
          }
          return json(200, {
            access_token: "loopback-token",
            refresh_token: "loopback-refresh",
            expires_in: 3600,
            scope: scopeString,
            token_type: "bearer",
          });
        }
        return json(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 3600,
          scope: scopeString,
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
      if (path === "/helix/subscriptions" && options.subscription) {
        const id = url.searchParams.get("user_id");
        const broadcaster_id = url.searchParams.get("broadcaster_id");
        return Promise.resolve(options.subscription(id, broadcaster_id)).then(
          tier => json(200, { data: tier ? [{ user_id: id, broadcaster_id, tier }] : [] }),
          () => json(500, { error: "server_error", message: "lookup down" }),
        );
      }
      if (path === "/helix/users") {
        return json(200, { data: [{ id: userId, login: userName, display_name: userName }] });
      }
      if (path === "/helix/streams") {
        return json(200, { data: [] });
      }
      if (path === "/helix/eventsub/subscriptions" && req.method === "POST") {
        const subscription = body || {};
        if (options.allowSubscription && !await options.allowSubscription(subscription.type)) {
          return json(403, { message: "subscription unavailable" });
        }
        subscriptions.push(subscription);
        notify(subscription, eventFor(subscription.type));
        return json(202, { data: [{ id: "sub-" + subscriptions.length, status: "enabled", type: subscription.type, version: subscription.version, condition: subscription.condition, transport: subscription.transport }] });
      }
      if (path === "/helix/chat/messages" && req.method === "POST") {
        return json(200, { data: [{ message_id: "msg-chat-1", is_sent: true }] });
      }
      if (path === "/helix/polls") {
        if (req.method === "GET") return json(200, { data: polls });
        if (req.method === "POST") {
          subscriptionCount += 1;
          const poll = {
            id: "poll-" + subscriptionCount,
            broadcaster_id: body?.broadcaster_id ?? userId,
            title: body?.title ?? "",
            choices: (body?.choices ?? []).map((choice, index) => ({ id: "poll-choice-" + index, title: choice.title, votes: 0 })),
            duration: body?.duration ?? 60,
            status: "ACTIVE",
            started_at: new Date().toISOString(),
          };
          polls.push(poll);
          return json(200, { data: [poll] });
        }
        if (req.method === "PATCH") {
          const poll = polls.find((item) => item.id === body?.id);
          if (!poll) return json(404, { error: "Not Found", status: 404, message: "no such poll" });
          poll.status = body?.status ?? poll.status;
          return json(200, { data: [poll] });
        }
      }
      if (path === "/helix/predictions") {
        if (req.method === "GET") return json(200, { data: predictions });
        if (req.method === "POST") {
          subscriptionCount += 1;
          const id = "prediction-" + subscriptionCount;
          const prediction = {
            id,
            broadcaster_id: body?.broadcaster_id ?? userId,
            title: body?.title ?? "",
            outcomes: (body?.outcomes ?? []).map((outcome, index) => ({ id: id + "-outcome-" + index, title: outcome.title, users: 0 })),
            prediction_window: body?.prediction_window ?? 60,
            status: "ACTIVE",
            winning_outcome_id: null,
          };
          predictions.push(prediction);
          return json(200, { data: [prediction] });
        }
        if (req.method === "PATCH") {
          const prediction = predictions.find((item) => item.id === body?.id);
          if (!prediction) return json(404, { error: "Not Found", status: 404, message: "no such prediction" });
          prediction.status = body?.status ?? prediction.status;
          if (body?.winning_outcome_id) prediction.winning_outcome_id = body.winning_outcome_id;
          return json(200, { data: [prediction] });
        }
      }
      if (path === "/helix/channel_points/custom_rewards") {
        if (req.method === "GET") return json(200, { data: rewards });
        if (req.method === "PATCH") {
          const reward = rewards.find((item) => item.id === url.searchParams.get("id"));
          if (!reward) return json(404, { error: "Not Found", status: 404, message: "no such reward" });
          Object.assign(reward, body || {});
          return json(200, { data: [reward] });
        }
      }
      if (path === "/helix/channel_points/custom_rewards/redemptions") {
        if (req.method === "GET") {
          const rewardId = url.searchParams.get("reward_id");
          const status = url.searchParams.get("status");
          const data = redemptions.filter((item) => (!rewardId || item.reward?.id === rewardId) && (!status || item.status === status));
          return json(200, { data });
        }
        if (req.method === "PATCH") {
          const ids = url.searchParams.getAll("id");
          const updated = [];
          for (const redemption of redemptions) {
            if (ids.includes(redemption.id)) {
              redemption.status = body?.status ?? redemption.status;
              updated.push(redemption);
            }
          }
          return json(200, { data: updated });
        }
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
    eventSubUrl,
    requests,
    subscriptions,
    polls,
    predictions,
    rewards,
    redemptions,
    eventSub,
    connections: () => wsConnections,
    reconnect: () => {
      for (const client of eventSub.clients) {
        client.send({
          metadata: { message_id: "reconnect-" + Math.random().toString(36).slice(2), message_type: "session_reconnect", message_timestamp: new Date().toISOString() },
          payload: { session: { id: "session-reconnect", status: "reconnecting", reconnect_url: eventSubUrl + "/?reconnect=1" } },
        });
      }
    },
    emitNotification: (type, event, messageId) => {
      notify({ type, version: "2", condition: {}, transport: { method: "websocket", session_id: "session-1" } }, event, messageId);
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await eventSub.close();
    },
  };
}
