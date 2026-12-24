import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { launchBrowser } from "../lib/browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

export default async function run() {
  const bundle = await build({
    stdin: {
      resolveDir: root, loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { Particles } from "./packages/overlay-primitives/src/index.tsx";
        const root = createRoot(document.querySelector("main"));
        window.render = layers => flushSync(() =>
          root.render(layers.map((props,i) => <Particles key={i} {...props}/>)));
      `,
    },
    jsx: "automatic", bundle: true, write: false,
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent('<body style="margin:0;background:#101322"><main></main></body>');
    await page.evaluate(() => {
      let now = 0, id = 0;
      const frames = new Map();
      performance.now = () => now;
      window.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
      window.cancelAnimationFrame = key => frames.delete(key);
      window.tick = ms => {
        now += ms;
        const batch = [...frames.values()];
        frames.clear();
        batch.forEach(fn => fn(now));
        return frames.size;
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const render = (...layers) => page.evaluate(l => window.render(l), layers);
    const tick = ms => page.evaluate(t => window.tick(t), ms);
    const pixels = () => page.evaluate(() => document.querySelector("canvas").toDataURL());
    const dir = root + ".agent-tmp/overlay-effects";
    mkdirSync(dir, { recursive: true });
    const shot = name => page.screenshot({ path: `${dir}/${name}.png` });
    const sparks = { trigger: 1, shape: "spark", trail: 6, colors: ["#ff805a", "#ffe4a3", "warn"],
      x: 0.26, y: 0.7, speed: 610, spread: 140, bounce: 0.8, gravity: 800, count: 100 };
    const diamonds = { trigger: 1, x: 0.73, y: 0.46, size: 10, gravity: 0, seed: 33,
      shape: [[0,-1],[0.65,0],[0,1],[-0.65,0]], colors: ["#79ffdd", "accentText", "#ab81ff"],
      attract: { x: 0.73, y: 0.46, strength: 370 }, trail: 3 };
    await render(sparks, diamonds);
    assert.equal(await tick(420), 2);
    await shot("burst");
    const first = await pixels();
    await render({ ...sparks, colors: [...sparks.colors] }, diamonds);
    assert.equal(await pixels(), first);
    await tick(440);
    assert.notEqual(await pixels(), first);
    await shot("return");
    await render({ ...sparks, trigger: 2 });
    assert.equal(await tick(420), 1);
    assert.equal(await pixels(), first);
    await render({ ...sparks, trigger: 3, seed: 9 });
    await tick(420);
    assert.notEqual(await pixels(), first);
    await render({ trigger: false });
    assert.equal(await tick(0), 0);
    assert.equal(await pixels(), "data:,");

    const center = () => page.evaluate(() => {
      const data = document.querySelector("canvas").getContext("2d").getImageData(0, 0, 800, 450).data;
      let x = 0, y = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (!data[i+3]) continue;
        x += (i / 4) % 800;
        y += Math.floor(i / 3200);
        n++;
      }
      return [Math.round(x / n), Math.round(y / n)];
    });
    const dot = { count: 1, speed: 0, gravity: 1000, bounce: 1 };
    await render(dot);
    await tick(650);
    assert.ok((await center())[1] > 420);
    await tick(250);
    assert.ok((await center())[1] < 350);
    await render({ ...dot, trigger: 5, gravity: 0, attract: { x: 1, y: 0.5, strength: 1000 } });
    await tick(500);
    assert.ok((await center())[0] > 520);
    assert.equal(await tick(700), 0);
    assert.equal(await pixels(), "data:,");

    await render(...Array(10).fill({ count: 1e9, trail: 1e9, durationMs: 1e9 }));
    assert.equal(await tick(80), 8);
    assert.equal(await tick(4920), 0);
    await render(sparks);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => document.querySelector("canvas").width === 0, null, { polling: 20 });
    await render(diamonds, sparks);
    assert.equal(await tick(100), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await render({ ...sparks, trigger: 6 });
    assert.equal(await tick(100), 1);
    await render();
    assert.equal(await tick(0), 0);
    assert.deepEqual(errors, []);
    console.log("Overlay effects screenshots:", dir);
  } finally {
    await browser.close();
  }
}
