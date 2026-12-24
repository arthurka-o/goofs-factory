import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { launchBrowser } from "../lib/browser.mjs";

const root = resolve(import.meta.dirname, "../..");
const evidence = resolve(root, ".agent-tmp/overlay-motion");

const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Motion, Text, Row, Box, injectBaseStyles } from "./packages/overlay-primitives/src/index.tsx";
injectBaseStyles();
const app = createRoot(document.querySelector("main"));
window.draw = ({ show = true, trigger = 1, label = "Mira", ...props } = {}) => {
  flushSync(() => app.render(
    <Row gap="md">
      {[label, "Pip", "Sol"].map((name, i) =>
        <section key={i}>
          <Motion show={show} trigger={trigger} durationMs={500} delayMs={50} staggerMs={80} index={i}
            frames={[{ y: 80, opacity: 0 }, { y: -8, scale: 1.05 }, {}]}
            exit={{ opacity: 0, y: 80 }} easing="linear" {...props}>
            {show && <Box padding="lg" radius="md" background="surface" width={188}>
              <Text as="div" color="accentText" size="sm" weight="bold">0{i+1}</Text>
              <Text size="xl" weight="bold">{name}</Text>
            </Box>}
          </Motion>
        </section>)}
    </Row>
  ));
};
window.first = () => document.querySelector("section > div");
window.seek = time => document.getAnimations().forEach(a => { a.pause(); a.currentTime = time; });
window.removeView = () => app.unmount();
`;

export default async function overlayMotion() {
  const bundle = await build({
    stdin: { contents: fixture, loader: "tsx", resolveDir: root },
    bundle: true, write: false, jsx: "automatic", platform: "browser",
  });
  await mkdir(evidence, { recursive: true });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 320 }, reducedMotion: "no-preference" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.setContent("<style>main{display:grid;place-items:center;height:100vh;background:#10121a}</style><main></main>");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const shot = name => page.screenshot({ path: resolve(evidence, name + ".png") });
    assert.deepEqual(await page.evaluate(() => {
      draw({ show: false });
      if (first()) throw Error("Initially hidden content mounted");
      draw();
      seek(250);
      return document.getAnimations().map(a => a.effect.getTiming().delay);
    }), [50, 130, 210]);
    await shot("stagger");
    assert.deepEqual(await page.evaluate(() => {
      const initial = first().getAnimations()[0];
      draw({ label: "Nia" });
      const same = first().getAnimations()[0] === initial;
      draw({ trigger: 2 });
      seek(175);
      return [same, initial.playState, first().textContent, getComputedStyle(first()).opacity];
    }), [true, "idle", "01Mira", "0.5"]);
    assert.deepEqual(await page.evaluate(() => {
      draw({ show: false });
      seek(0);
      const entry = getComputedStyle(first()).opacity;
      seek(250);
      const exit = getComputedStyle(first()).opacity;
      draw({ trigger: 3 });
      seek(0);
      return [entry, exit, getComputedStyle(first()).opacity];
    }), ["0.5", "0.25", "0.25"]);
    await page.evaluate(() => document.getAnimations().forEach(a => a.finish()));
    await page.waitForFunction(() => !document.getAnimations().length);
    await shot("settled");
    assert.equal(await page.evaluate(() => {
      draw({ show: false });
      seek(250);
      return first().textContent;
    }), "01Mira");
    await shot("exit");
    await page.evaluate(() => document.getAnimations().forEach(a => a.finish()));
    await page.waitForFunction(() => !first());
    assert.deepEqual(await page.evaluate(() => {
      draw({ easing: "spring", frames: [{ x: -100 }, {}], shake: 10, loop: true });
      seek(250);
      const css = getComputedStyle(first());
      return [new DOMMatrix(css.transform).m41 > 0, css.translate, first().getAnimations().every(a => a.effect.getTiming().iterations === Infinity)];
    }), [true, "10px", true]);
    await page.evaluate(() => {
      draw({ show: false });
      seek(250);
      draw({ loop: true, frames: [{ x: -100 }, {}] });
      document.getAnimations().forEach(a => a.finish());
    });
    await page.waitForFunction(() => first().getAnimations().some(a => a.effect.getTiming().iterations === Infinity));
    assert.equal(await page.evaluate(() => {
      seek(0);
      return new DOMMatrix(getComputedStyle(first()).transform).m41;
    }), -100);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => !document.getAnimations().length);
    assert.equal(await page.evaluate(() => getComputedStyle(first()).opacity), "1");
    await shot("reduced");
    assert.equal(await page.evaluate(() => {
      draw({ show: false });
      return first();
    }), null);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.deepEqual(await page.evaluate(() => {
      draw({ loop: true, shake: 8 });
      const active = document.getAnimations();
      removeView();
      return [active.length, active.every(a => a.playState === "idle")];
    }), [6, true]);
    assert.deepEqual(errors, []);
    console.log("Motion screenshots:", evidence);
  } finally {
    await browser.close();
  }
}
