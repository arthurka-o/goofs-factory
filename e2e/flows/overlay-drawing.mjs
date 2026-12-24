import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { launchBrowser } from "../lib/browser.mjs";

const scene = `
import { createRoot } from "react-dom/client";
import { Drawing, Shape, ArtText, injectBaseStyles } from "./packages/overlay-primitives/src/index.tsx";

injectBaseStyles();
const edge = { stroke: "bgDeep", strokeWidth: 10, shadow: { color: "bgDeep", y: 6 } };
createRoot(document.getElementById("root")).render(
  <Drawing width={800} height={320}>
    <Shape kind="ellipse" x={173} y={161} rx={108} ry={108} fill="bgDeep" />
    <Shape kind="arc" x={173} y={161} r={96} start={44} sweep={-300} stroke="info" strokeWidth={8} />
    <Shape kind="arc" x={173} y={161} r={96} start={60} sweep={28} stroke="warn" strokeWidth={8} />
    <Shape kind="star" x={173} y={161} r={86} rotate={-12} fill={{colors:["text","warn","danger"], radial:true}} {...edge} />
    <Shape kind="rect" x={149} y={140} width={9} height={21} radius={5} fill="bgDeep" />
    <Shape kind="rect" x={186} y={140} width={9} height={21} radius={5} fill="bgDeep" />
    <Shape kind="path" d="M160 173 Q172 188 184 173" stroke="bgDeep" strokeWidth={6} fill="none" />
    <Shape kind="polygon" points="39,104 70,116 48,83" fill="danger" />
    <Shape kind="circle" x={65} y={65} r={7} fill="warn" shadow={{color:"danger",y:6}} />
    <Shape kind="polyline" points="275,79 293,62 295,78 314,62" stroke="info" strokeWidth={6} />
    <ArtText path="M315 127 Q510 4 705 127" anchor="middle" size={30} spacing={5} {...edge}>BONUS ROUND</ArtText>
    <ArtText x={510} y={205} anchor="middle" size={102} weight={900} italic
      fill={{colors:["text","warn","danger"],angle:90}} {...edge}>+500</ArtText>
    <Shape kind="path" d="M335 248 Q510 206 686 239 L371 253 Z" fill={{colors:["danger","warn"]}} />
  </Drawing>
);
`;

export default async function overlayDrawing() {
  const bundle = await build({
    stdin: { contents: scene, loader: "tsx", resolveDir: resolve(import.meta.dirname, "../..") },
    bundle: true, write: false, jsx: "automatic", platform: "browser",
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 320 }, offline: true });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("textPath").waitFor({ timeout: 5000 });
    const path = join(mkdtempSync(join(tmpdir(), "overlay-drawing-")), "drawing.png");
    const png = await page.screenshot({ path, omitBackground: true });
    console.log(path);
    const pixels = await page.evaluate(async base64 => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
      const count = (y, height, test) => {
        const { data } = ctx.getImageData(330, y, 360, height);
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 255 && test(data[i], data[i + 1], data[i + 2])) n++;
        }
        return n;
      };
      return {
        outside: pixel(0, 0), arc: pixel(77, 161), center: pixel(171, 153),
        curved: count(25, 85, r => r > 245),
        gold: count(110, 100, (r, g, b) => r > 230 && g > 180 && b < 160),
        coral: count(110, 100, (r, g) => r > 230 && g < 175),
        shadow: pixel(65, 75),
      };
    }, png.toString("base64"));
    assert.deepEqual(errors, []);
    assert.deepEqual(pixels.outside, [0, 0, 0, 0]);
    assert.deepEqual(pixels.arc, [118, 152, 253, 255]);
    assert.ok(pixels.center[0] > 240 && pixels.center[2] > 225, "radial highlight");
    assert.deepEqual(pixels.shadow, [241, 116, 113, 255]);
    for (const k of ["curved", "gold", "coral"]) assert.ok(pixels[k] > 100, `${k}: ${pixels[k]} pixels`);
  } finally {
    await browser.close();
  }
}
