import type { ModelCapabilities, RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";

// OpenAI SDK's openai-model-catalog lists these image families and aliases.
// GPT Image supports input files, including dated snapshots of these models.
const imageFamilies = [
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2",
  "gpt-image-1.5",
  "gpt-image-1-mini",
  "gpt-image-1",
  "chatgpt-image-latest",
  "dall-e-2",
];
// DALL-E 3 generates images but does not edit them.
const generationOnly = ["dall-e-3"];
// OpenAI SDK's speech capability table, including dated aliases.
const legacySpeechFamilies = ["tts-1", "tts-1-hd"];
const speechFamilies = [...legacySpeechFamilies, "gpt-4o-mini-tts"];
// Known embedding families accept the dimensions parameter.
const embeddingFamilies = ["text-embedding-3-small", "text-embedding-3-large"];
// These older embedding models don't accept dimensions, but must not be
// offered as conversation models.
const olderEmbeddings = ["text-embedding-ada-002"];
// Other known non-conversation endpoints outside the plugin's offers.
const otherFamilies = [
  "whisper-1",
  "gpt-4o-transcribe",
  "gpt-4o-mini-transcribe",
  "gpt-4o-transcribe-diarize",
  "gpt-realtime",
  "gpt-4o-realtime-preview",
  "gpt-4o-mini-realtime-preview",
  "gpt-realtime-translate",
  "omni-moderation",
  "text-moderation",
  "sora-2",
];

function matches(id: string, families: readonly string[]): boolean {
  return families.some((family) => id === family || id.startsWith(family + "-"));
}

export function isLegacySpeechModel(id: string): boolean {
  return matches(id, legacySpeechFamilies);
}

export function openAIModelFacts(id: string): {
  id: string;
  kinds?: RequestKind[];
  facts: Partial<ModelCapabilities>;
} {
  const nonChat = { formats: [] as const, vision: false, tools: false };
  if (matches(id, imageFamilies))
    return {
      id,
      kinds: ["images", "images.edit"],
      facts: { ...nonChat, imageReferences: "edits" },
    };
  if (matches(id, generationOnly))
    return {
      id,
      kinds: ["images"],
      facts: { ...nonChat, imageReferences: "none" },
    };
  if (matches(id, speechFamilies)) return { id, kinds: ["speech"], facts: nonChat };
  if (matches(id, olderEmbeddings))
    return {
      id,
      kinds: ["embeddings"],
      facts: { ...nonChat, embeddingDimensions: 1536 },
    };
  if (matches(id, embeddingFamilies)) return { id, kinds: ["embeddings"], facts: nonChat };
  if (matches(id, otherFamilies)) return { id, kinds: [], facts: nonChat };
  // The public catalogs describe the remaining models. Conversation callers
  // use Responses, even though the provider also dispatches explicit Chat.
  return { id, facts: { formats: ["responses", "chat"] } };
}
