// A development view bundle. It follows the same handshake the real view uses: it waits for the
// hello, adopts the message port, answers with ready and mounts a scene.
(function () {
  var boot = window.__GOOF_BOOT__;
  var port = null;
  var state = null;

  function render() {
    var root = document.getElementById("root");
    if (!root) return;
    root.textContent = "";
    var title = document.createElement("div");
    title.textContent = "goofs overlay dev view";
    title.style.cssText = "padding:16px;font:600 28px/1.2 system-ui,sans-serif;color:#fafafa";
    var body = document.createElement("pre");
    body.textContent = JSON.stringify(state, null, 2);
    body.style.cssText = "padding:0 16px;font:14px/1.5 ui-monospace,monospace;color:#aeaeae";
    root.appendChild(title);
    root.appendChild(body);
  }

  // The binary batch layout: a 64 byte header, then one operation block with the entity ids
  // followed by the column values of every entity.
  function gfsb(sceneId, generation, seq, tick, entities) {
    var rowBytes = 32;
    var payloadBytes = 8 + entities.length * rowBytes;
    var buffer = new ArrayBuffer(64 + payloadBytes);
    var view = new DataView(buffer);
    view.setUint32(0, 0x42465347, true);
    view.setUint8(4, 1);
    view.setUint8(5, 1);
    view.setUint16(6, 0, true);
    for (var index = 0; index < sceneId.length; index += 1) {
      view.setUint8(8 + index, sceneId.charCodeAt(index));
    }
    view.setUint32(40, generation, true);
    view.setUint32(44, seq, true);
    view.setUint32(48, tick, true);
    view.setUint8(52, 1);
    view.setUint8(53, 0x7f);
    view.setUint16(54, 0, true);
    view.setUint32(56, payloadBytes, true);
    view.setUint32(60, 0, true);
    view.setUint8(64, 1);
    view.setUint8(65, 2);
    view.setUint16(66, entities.length, true);
    view.setUint32(68, 0, true);
    var offset = 72;
    entities.forEach(function (entity) {
      view.setUint32(offset, entity.id, true);
      offset += 4;
    });
    entities.forEach(function (entity) {
      view.setFloat32(offset, entity.x, true);
      offset += 4;
      view.setFloat32(offset, entity.y, true);
      offset += 4;
      view.setFloat32(offset, entity.scale, true);
      offset += 4;
      view.setFloat32(offset, entity.rotation, true);
      offset += 4;
      view.setUint8(offset, entity.r);
      view.setUint8(offset + 1, entity.g);
      view.setUint8(offset + 2, entity.b);
      view.setUint8(offset + 3, entity.a);
      offset += 4;
      view.setUint16(offset, entity.frame, true);
      offset += 2;
      view.setFloat32(offset, entity.depth, true);
      offset += 4;
      view.setUint16(offset, 0, true);
      offset += 2;
    });
    return buffer;
  }

  function spriteEntities() {
    var out = [];
    for (var index = 0; index < 24; index += 1) {
      out.push({
        id: index + 1,
        x: 120 + index * 60,
        y: 240 + (index % 5) * 90,
        scale: 1,
        rotation: 0,
        r: 118,
        g: 152,
        b: 253,
        a: 220,
        frame: 0,
        depth: index / 24,
      });
    }
    return out;
  }

  function handle(message) {
    if (!message) return;
    if (message.tag === "state") {
      state = message.state;
      render();
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.tag !== "hello") return;
    if (!boot || data.nonce !== boot.nonce) return;
    if (port) return;
    port = event.ports && event.ports[0];
    if (!port) return;
    port.onmessage = function (event) {
      handle(event.data);
    };
    port.start();
    port.postMessage({
      tag: "ready",
      protocol: 1,
      nonce: boot.nonce,
      fingerprint: "dev-view",
      bundleHash: "dev-view",
      usedPrimitives: [],
      usedAssets: [],
      usedAudioCues: [],
    });
    port.postMessage({
      tag: "scene.mount",
      sceneId: "demo",
      rect: { x: 0, y: 0, width: 1920, height: 1080 },
      z: 0,
      fit: "contain",
      visible: true,
    });
    port.postMessage({
      tag: "scene.mount",
      sceneId: "sprites",
      rect: { x: 0, y: 0, width: 1920, height: 1080 },
      z: 1,
      fit: "contain",
      visible: true,
    });
    port.postMessage({
      tag: "scene.spec",
      sceneId: "sprites",
      generation: 1,
      spec: {
        version: 1,
        kind: "sprites",
        capacity: 64,
        bounds: { width: 1920, height: 1080 },
        sprite: { shape: "rect", width: 18, height: 18, color: "#7698fd" },
      },
    });
    port.postMessage(
      {
        tag: "scene.batch",
        sceneId: "sprites",
        generation: 1,
        seq: 1,
        bytes: gfsb("sprites", 1, 1, 1, spriteEntities()),
      },
      [],
    );
    port.postMessage({
      tag: "scene.spec",
      sceneId: "demo",
      generation: 1,
      spec: {
        version: 1,
        kind: "visual-recipe",
        capacity: 4096,
        seed: 7,
        bounds: { width: 1920, height: 1080 },
        sprite: { shape: "rect", width: 12, height: 12 },
        recipe: {
          preset: "confetti",
          emitRate: 40,
          lifeMs: [1200, 2800],
          speed: [80, 220],
          gravity: [120, 60],
          size: [6, 14],
          alpha: [0.7, 1],
          colorPalette: ["#f2cf76", "#f17471", "#6bd586", "#7698fd"],
        },
      },
    });
    render();
  });
})();
