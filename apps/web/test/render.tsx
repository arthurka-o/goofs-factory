import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The app's tsconfig keeps `jsx: preserve` for Next, which tsx compiles to `React.createElement`.
(globalThis as { React?: unknown }).React = React;

const { module: path, name, props } = JSON.parse(readFileSync(0, "utf8")) as {
  module: string;
  name: string;
  props: Record<string, unknown>;
};
const loaded = (await import(path)) as Record<string, React.ComponentType<Record<string, unknown>>>;
process.stdout.write(renderToStaticMarkup(React.createElement(loaded[name]!, props)));
