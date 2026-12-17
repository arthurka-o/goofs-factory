import { componentCatalog } from "@goofs/goof-sdk/catalog";
import type { ComponentCatalogEntry, ComponentCategory, ComponentName } from "@goofs/goof-sdk/catalog";

export { catalogByCategory, catalogEntry, componentCatalog, componentNames } from "@goofs/goof-sdk/catalog";
export type { ComponentCatalogEntry, ComponentCategory, ComponentName } from "@goofs/goof-sdk/catalog";

/** Prop keys per component. The host reads it for component metadata. */
export const catalogProps: Readonly<Record<ComponentName, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    componentCatalog.map((entry: ComponentCatalogEntry) => [entry.name, Object.freeze([...entry.props])]),
  ) as Record<ComponentName, readonly string[]>,
);

export const catalogCategories: readonly ComponentCategory[] = [
  "layout",
  "typography",
  "content",
  "data",
  "scene",
  "media",
];
