import { EMBEDDING_OUTPUT, type CatalogEntryCapabilities } from "./types";

export function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

export function stringList(value: unknown): string[] | undefined {
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value;
  }
  return undefined;
}

export function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function smallerWindow(a: unknown, b: unknown): number | undefined {
  const first = positiveInteger(a);
  const second = positiveInteger(b);
  return first !== undefined && second !== undefined ? Math.min(first, second) : (first ?? second);
}

export function modalityCapabilities(input: unknown, output: unknown): CatalogEntryCapabilities {
  const caps: CatalogEntryCapabilities = {};
  const inputs = stringList(input);
  if (inputs !== undefined) {
    caps.vision = inputs.includes("image");
    caps.audio = inputs.includes("audio");
    caps.video = inputs.includes("video");
  }
  const outputs = stringList(output);
  if (outputs !== undefined) {
    caps.text = outputs.includes("text");
    caps.imageOutput = outputs.includes("image");
    if (outputs.includes("embeddings")) caps[EMBEDDING_OUTPUT] = true;
  }
  return caps;
}
