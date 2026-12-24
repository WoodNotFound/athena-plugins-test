import { modalityCapabilities, record, smallerWindow, stringList } from "./entry-fields";
import type { OpenRouterEntry } from "./types";

export function fromOpenRouter(raw: unknown): OpenRouterEntry | undefined {
  const entry = record(raw);
  if (typeof entry?.id !== "string" || !entry.id.trim()) return undefined;

  const architecture = record(entry.architecture);
  const caps = modalityCapabilities(
    architecture?.input_modalities,
    architecture?.output_modalities,
  );
  const parameters = stringList(entry.supported_parameters);
  if (parameters !== undefined) caps.tools = parameters.includes("tools");
  const window = smallerWindow(entry.context_length, record(entry.top_provider)?.context_length);
  if (window !== undefined) caps.contextWindow = window;

  return { id: entry.id, caps };
}
