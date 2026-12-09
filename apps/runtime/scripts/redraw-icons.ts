/** Redraws every goof's mark with today's icon stage: how a selection change reaches goofs built before it. */
import { join } from "node:path";
import { createHarness, createModel, readBrandPalette } from "@goofs/harness";
import { resolveLlmVendor } from "@goofs/llm";
import { db } from "../src/db";
import { env } from "../src/env";
import { createIconStock } from "../src/generation/icon-stock";
import { backfillIcons } from "../src/generation/goof-icon";
import { loadWorkedExample } from "../src/goof/example";

const result = await backfillIcons(
  {
    db,
    harness: createHarness({
      model: createModel(resolveLlmVendor()),
      runTests: async () => [],
      example: await loadWorkedExample(env.goofsDir),
    }),
    stock: createIconStock({
      cataloguePath: join(env.iconDir, "catalogue.json"),
      cacheDir: join(env.iconDir, "parts"),
    }),
    palette: readBrandPalette(env.brandCssPath),
  },
  { all: true }
);

console.log(`[icon] drawn ${result.drawn}, failed ${result.failed}`);
if (result.failed > 0) process.exitCode = 1;
