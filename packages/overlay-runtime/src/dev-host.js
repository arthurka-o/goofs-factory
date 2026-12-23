// The development host panel: it drives the trusted shell through window.__GOOFS_OVERLAY__.
(function () {
  var states = [
    { id: "initial", label: "initial", value: { score: 0, round: 1, players: [] } },
    { id: "nonEmpty", label: "non empty", value: { score: 42, round: 3, players: ["arthur", "goof"] } },
    { id: "longText", label: "long text", value: { score: 1, round: 1, players: ["x".repeat(400)] } },
  ];

  function panel() {
    var box = document.createElement("div");
    box.style.cssText = [
      "position:fixed",
      "top:12px",
      "left:12px",
      "z-index:1000",
      "padding:12px",
      "border-radius:8px",
      "background:rgba(22,22,22,0.92)",
      "color:#fafafa",
      "font:12px/1.5 ui-monospace,monospace",
    ].join(";");
    document.body.appendChild(box);
    var chips = document.createElement("div");
    chips.style.cssText = "display:flex;gap:6px;flex-wrap:wrap";
    box.appendChild(chips);
    var log = document.createElement("pre");
    log.style.cssText = "margin:8px 0 0;white-space:pre-wrap";
    box.appendChild(log);
    return { box: box, chips: chips, log: log };
  }

  var view = panel();
  var current = states[0];

  function draw() {
    view.chips.textContent = "";
    states.forEach(function (state) {
      var button = document.createElement("button");
      button.textContent = state.label;
      button.style.cssText = "cursor:pointer;color:#fafafa;background:transparent;border:1px solid #ffffff33;border-radius:4px;padding:2px 8px";
      button.addEventListener("click", function () {
        current = state;
        if (window.__GOOFS_OVERLAY__) window.__GOOFS_OVERLAY__.setState(state.value);
      });
      view.chips.appendChild(button);
    });
  }
  draw();

  setInterval(function () {
    var api = window.__GOOFS_OVERLAY__;
    if (!api) {
      view.log.textContent = "waiting for the shell";
      return;
    }
    var health = api.getHealth();
    var summaries = api.getSummaries();
    view.log.textContent = [
      "phase: " + api.phase + "  backend: " + (api.getBackend() || "none"),
      "health: " + health.length,
    ]
      .concat(
        health.slice(-4).map(function (event) {
          return "  " + event.kind + ": " + event.message;
        }),
      )
      .concat(
        summaries.map(function (summary) {
          return "scene " + summary.sceneId + " drawn " + summary.drawnCount + "/" + summary.visibleCount;
        }),
      )
      .join("\n");
  }, 500);
})();
