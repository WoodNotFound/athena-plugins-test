import type { SharedV4ProviderMetadata } from "@ai-sdk/provider";

import type { ProviderState } from "./provider-state";

export type Metadata = SharedV4ProviderMetadata;

/**
 * Which part of an answer its metadata belongs to. A signature that comes with
 * text signs that text and nothing around it (Gemini). One that comes alone,
 * or on the block's start or end, holds for the block (Claude). A vendor
 * refuses every later turn that has a signature elsewhere.
 */
type At = "start" | "delta" | "end";

/** The pieces of one text block, by length: the text is in its message. */
export interface TextPieces {
  pieces: NonNullable<ProviderState["texts"]>[string];
  /** The last piece has its metadata from the block's start alone. */
  fromStart: boolean;
}

/** The pieces of one thinking block. */
export interface ThoughtPieces {
  pieces: NonNullable<ProviderState["reasoning"]>;
  /** The last piece came with its signature, which covers nothing after it. */
  signed: boolean;
}

export const newText = (): TextPieces => ({
  pieces: [{ length: 0 }],
  fromStart: false,
});

export const newThought = (): ThoughtPieces => ({
  pieces: [{ text: "" }],
  signed: false,
});

export function addText(
  block: TextPieces,
  length: number,
  metadata: Metadata | undefined,
  at: At,
): void {
  if (length === 0 && !metadata) return;
  const last = block.pieces.at(-1)!;
  if (at !== "delta") {
    const merged = merge(last.metadata, metadata);
    if (merged) last.metadata = merged;
    block.fromStart = at === "start";
    return;
  }
  // A start says again what its first delta says.
  const first =
    last.length === 0 && (!last.metadata || (block.fromStart && same(last.metadata, metadata)));
  const joins = metadata ? first : !last.metadata || block.fromStart;
  if (joins) last.length += length;
  else block.pieces.push({ length });
  if (!metadata) return;
  block.pieces.at(-1)!.metadata = metadata;
  block.fromStart = false;
}

export function addThought(
  block: ThoughtPieces,
  text: string,
  metadata: Metadata | undefined,
  at: At,
): void {
  const last = block.pieces.at(-1)!;
  const signs = text !== "" && isSignature(metadata);
  const another =
    text && last.text ? signs || (block.signed && !metadata) : replaces(last.metadata, metadata);
  if (at === "delta" && another) {
    block.pieces.push({ text: "" });
    block.signed = false;
  }
  const piece = block.pieces.at(-1)!;
  piece.text += text;
  if (signs) block.signed = true;
  const merged = merge(piece.metadata, metadata);
  if (merged) piece.metadata = merged;
}

/** Adds up per provider; what comes later wins. */
export function merge(
  first: Metadata | undefined,
  second: Metadata | undefined,
): Metadata | undefined {
  if (!first || !second) return first ?? second;
  const merged = { ...first };
  for (const [provider, values] of Object.entries(second))
    merged[provider] = { ...merged[provider], ...values };
  return merged;
}

/**
 * Whether a delta's metadata signs its text. Numbers only count, and the SDKs'
 * `itemId` names the block: xAI repeats it on every token.
 */
const isSignature = (metadata: Metadata | undefined) =>
  Object.values(metadata ?? {}).some((values) =>
    Object.entries(values).some(([name, value]) => typeof value === "string" && name !== "itemId"),
  );

/** Whether the second would overwrite a string of the first with another. */
const replaces = (first: Metadata | undefined, second: Metadata | undefined) =>
  Object.entries(second ?? {}).some(([provider, values]) =>
    Object.entries(values).some(([name, value]) => {
      const before = first?.[provider]?.[name];
      return typeof before === "string" && typeof value === "string" && before !== value;
    }),
  );

const same = (first: Metadata | undefined, second: Metadata | undefined) =>
  JSON.stringify(first) === JSON.stringify(second);
