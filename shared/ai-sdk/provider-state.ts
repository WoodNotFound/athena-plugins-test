import type { SharedV4ProviderMetadata } from "@ai-sdk/provider";

/**
 * What must return to the vendor unchanged: Claude's thinking signatures,
 * Gemini's thought signatures, DeepSeek's reasoning. A Responses item has no
 * field for them, so they travel in a reasoning item's `encrypted_content`,
 * which every caller already keeps and sends back as it is.
 */
export type ProviderState = {
  reasoning?: Array<{ text: string; metadata?: SharedV4ProviderMetadata }>;
  toolCalls?: Record<string, SharedV4ProviderMetadata>; // by call_id
  /**
   * By message item id: the text's consecutive pieces, by length, each with
   * its own metadata. A length counts as JavaScript's `string.length` does.
   */
  texts?: Record<string, Array<{ length: number; metadata?: SharedV4ProviderMetadata }>>;
};

const PREFIX = "athena.v1.";

export function encodeState(state: ProviderState): string {
  return PREFIX + Buffer.from(JSON.stringify(state)).toString("base64url");
}

/** The state, or `undefined` for anything `encodeState` did not write. */
export function decodeState(value: string): ProviderState | undefined {
  if (!value.startsWith(PREFIX)) return undefined;
  let state: unknown;
  try {
    state = JSON.parse(Buffer.from(value.slice(PREFIX.length), "base64url").toString());
  } catch {
    return undefined;
  }
  return isState(state) ? state : undefined;
}

function isState(value: unknown): value is ProviderState {
  if (!isObject(value)) return false;
  const { reasoning, toolCalls, texts } = value;
  return (
    (reasoning === undefined || isListOf(reasoning, (part) => typeof part.text === "string")) &&
    (toolCalls === undefined ||
      (isObject(toolCalls) && Object.values(toolCalls).every(isMetadata))) &&
    (texts === undefined ||
      (isObject(texts) &&
        Object.values(texts).every((pieces) =>
          isListOf(pieces, ({ length }) => Number.isInteger(length) && Number(length) >= 0),
        )))
  );
}

function isListOf(value: unknown, isPart: (part: Record<string, unknown>) => boolean): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (part) =>
        isObject(part) &&
        isPart(part) &&
        (part.metadata === undefined || isMetadata(part.metadata)),
    )
  );
}

function isMetadata(value: unknown): boolean {
  return isObject(value) && Object.values(value).every(isObject);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
