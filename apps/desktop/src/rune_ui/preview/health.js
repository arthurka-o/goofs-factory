(() => {
  const api = window.__GOOFS_OVERLAY__;
  if (window.__GOOFS_OVERLAY_ERROR__ || document.getElementById("goofs-overlay")) return -1;
  if (!api) return 0;
  if (location.pathname !== "/obs/" + api.instanceId || api.phase === "failed" || api.phase === "disposed" ||
      api.getHealth().some(e => ["view", "socket", "host", "asset", "shell"].includes(e.kind))) return -1;
  return api.isReady() ? 1 : 0;
})()
