import { componentCatalog, componentNames } from "./metadata.generated.js";
import type { ComponentCategory, ComponentCatalogEntry, ComponentName } from "./metadata.generated.js";

/** Canonical component catalog. The overlay implementation and the host metadata read this list. */
export { componentCatalog, componentNames };
export type { ComponentCategory, ComponentCatalogEntry, ComponentName };

/** Looks up one catalog entry by component name. */
export function catalogEntry(name: string): ComponentCatalogEntry | undefined {
  return componentCatalog.find((entry) => entry.name === name);
}

/** Lists the components of one category. */
export function catalogByCategory(category: ComponentCategory): readonly ComponentCatalogEntry[] {
  return componentCatalog.filter((entry) => entry.category === category);
}
