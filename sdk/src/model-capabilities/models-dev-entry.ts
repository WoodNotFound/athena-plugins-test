import { modalityCapabilities, positiveInteger, record } from "./entry-fields";
import type { ModelsDevEntry } from "./types";

export function fromModelsDev(raw: unknown, providerKey: string): ModelsDevEntry | undefined {
  const entry = record(raw);
  if (typeof entry?.id !== "string" || !entry.id.trim()) return undefined;

  const modalities = record(entry.modalities);
  const caps = modalityCapabilities(modalities?.input, modalities?.output);
  if (typeof entry.tool_call === "boolean") caps.tools = entry.tool_call;
  const window = positiveInteger(record(entry.limit)?.context);
  if (window !== undefined) caps.contextWindow = window;

  return { id: entry.id, provider: providerKey, caps };
}
