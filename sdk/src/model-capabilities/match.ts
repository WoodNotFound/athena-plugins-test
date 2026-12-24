import { positiveInteger } from "./entry-fields";
import {
  BOOLEAN_KEYS,
  EMBEDDING_OUTPUT,
  type CatalogEntryCapabilities,
  type ModelsDevEntry,
  type ModelsDevMatch,
  type OpenRouterEntry,
} from "./types";

function splitId(id: string): { vendor?: string; base: string } {
  const normalized = id.toLowerCase();
  const slash = normalized.indexOf("/");
  return slash < 0
    ? { base: normalized }
    : { vendor: normalized.slice(0, slash), base: normalized.slice(slash + 1) };
}

function vendorKey(vendor: string): string {
  return vendor.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function matchOpenRouter(
  id: string,
  entries: readonly OpenRouterEntry[],
): OpenRouterEntry | undefined {
  const exact = entries.filter((entry) => entry.id.toLowerCase() === id.toLowerCase());
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  if (id.includes(":")) return undefined;

  const { vendor, base } = splitId(id);
  const matches = entries.filter((entry) => {
    if (entry.id.includes(":")) return false;
    const other = splitId(entry.id);
    // OpenRouter's own router entries (auto, free...) only match exactly.
    if (other.vendor !== undefined && vendorKey(other.vendor) === "openrouter") return false;
    return (
      other.base === base &&
      (vendor === undefined ||
        (other.vendor !== undefined && vendorKey(other.vendor) === vendorKey(vendor)))
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function matchModelsDev(
  id: string,
  entries: readonly ModelsDevEntry[],
  vendor?: string,
): ModelsDevMatch | undefined {
  const requested = splitId(id);
  if (
    requested.vendor !== undefined &&
    vendor !== undefined &&
    vendorKey(requested.vendor) !== vendorKey(vendor)
  )
    return undefined;

  const knownVendor = requested.vendor ?? vendor;
  const matches = entries.filter((entry) => {
    if (knownVendor !== undefined && vendorKey(entry.provider) !== vendorKey(knownVendor)) {
      return false;
    }
    if (id.includes(":")) return entry.id.toLowerCase() === id.toLowerCase();
    return !entry.id.includes(":") && splitId(entry.id).base === requested.base;
  });

  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  if (knownVendor !== undefined) return undefined;

  // With no vendor, every hit must report the same known value.
  const first = matches[0]!.caps;
  const caps: CatalogEntryCapabilities = {};
  for (const key of BOOLEAN_KEYS) {
    const value = first[key];
    if (value !== undefined && matches.every((entry) => entry.caps[key] === value)) {
      caps[key] = value;
    }
  }
  const window = positiveInteger(first.contextWindow);
  if (window !== undefined && matches.every((entry) => entry.caps.contextWindow === window)) {
    caps.contextWindow = window;
  }
  if (matches.every((entry) => entry.caps[EMBEDDING_OUTPUT])) {
    caps[EMBEDDING_OUTPUT] = true;
  }
  return { id, caps };
}
