import { positiveInteger, smallerWindow } from "./entry-fields";
import {
  BOOLEAN_KEYS,
  EMBEDDING_OUTPUT,
  type CapabilityKey,
  type CatalogCapabilities,
  type CatalogEntryCapabilities,
} from "./types";

/** Whether a matched entry says anything at all. */
function knowsSomething(entry: CatalogEntryCapabilities | null | undefined) {
  if (!entry) return false;
  return (
    BOOLEAN_KEYS.some((key) => entry[key] !== undefined) ||
    positiveInteger(entry.contextWindow) !== undefined
  );
}

/**
 * Combine matched facts. `undefined` means the catalog could not be read
 * (recorded in `missing`); `null` means it was read but has no matching model.
 * `source` names only the sides that contributed a known fact.
 */
export function crossCheck(
  a?: CatalogEntryCapabilities | null,
  b?: CatalogEntryCapabilities | null,
): CatalogCapabilities {
  const result: CatalogCapabilities = {};
  const missing: NonNullable<CatalogCapabilities["missing"]> = [];
  if (a === undefined) missing.push("openrouter");
  if (b === undefined) missing.push("models.dev");
  if (missing.length) result.missing = missing;
  const fromA = knowsSomething(a);
  const fromB = knowsSomething(b);
  if (fromA && fromB) result.source = "both";
  else if (fromA) result.source = "openrouter";
  else if (fromB) result.source = "models.dev";

  const conflicts: CapabilityKey[] = [];
  for (const key of BOOLEAN_KEYS) {
    const left = a?.[key];
    const right = b?.[key];
    if (left !== undefined && right !== undefined && left !== right) {
      result[key] = false;
      // Embedding catalogs sometimes describe vector output as text.
      if (key !== "text" || (!a?.[EMBEDDING_OUTPUT] && !b?.[EMBEDDING_OUTPUT])) {
        conflicts.push(key);
      }
    } else {
      const value = left ?? right;
      if (value !== undefined) result[key] = value;
    }
  }

  const leftWindow = positiveInteger(a?.contextWindow);
  const rightWindow = positiveInteger(b?.contextWindow);
  const window = smallerWindow(leftWindow, rightWindow);
  if (window !== undefined) result.contextWindow = window;
  // Measure the difference relative to the smaller, usable window.
  if (
    leftWindow !== undefined &&
    rightWindow !== undefined &&
    Math.abs(leftWindow - rightWindow) >= Math.min(leftWindow, rightWindow) * 0.05
  ) {
    conflicts.push("contextWindow");
  }
  if (conflicts.length) result.conflicts = conflicts;
  return result;
}
