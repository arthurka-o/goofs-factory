import { baseCss } from "./base.js";

export const BASE_STYLE_ATTRIBUTE = "data-gf-base";

/** Writes the overlay stylesheet once. The sandboxed iframe allows inline styles only. */
export function injectBaseStyles(css: string = baseCss): void {
  if (typeof document === "undefined") return;
  if (document.querySelector("style[" + BASE_STYLE_ATTRIBUTE + "]")) return;
  const style = document.createElement("style");
  style.setAttribute(BASE_STYLE_ATTRIBUTE, "");
  style.textContent = css;
  document.head.appendChild(style);
}
