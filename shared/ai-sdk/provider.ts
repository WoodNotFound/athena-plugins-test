import type { LanguageModelV4, TranscriptionModelV4 } from "@ai-sdk/provider";
import {
  type AthenaPluginApi,
  type PluginAccount,
  type PluginProvider,
  PluginSettingsError,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type ProviderModel,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";

import { answerCall } from "./call";
import { answerChat } from "./chat";
import { answerEmbeddings, type EmbeddingOptions } from "./embeddings";
import { safeError } from "./errors";
import { linkTo, type SdkContext, type VendorAddress } from "./fetch";
import { answerImage, type ImageOptions } from "./images";
import { answerResponses, type LanguageOptions, type VendorCall } from "./responses";
import type { VendorRules } from "./rules";
import { answerSpeech, type SpeechOptions } from "./speech";
import { answerTranscription } from "./transcription";

export { PLACEHOLDER_KEY, type SdkContext, type VendorSecret } from "./fetch";
export type { VendorRules } from "./rules";

export interface AiSdkProviderOptions {
  id: string;
  /** Where the key goes: a fixed address, or a plugin-level url field and what follows it. */
  address: VendorAddress;
  language?: (id: string, context: SdkContext) => LanguageModelV4;
  embedding?: EmbeddingOptions;
  image?: ImageOptions;
  speech?: SpeechOptions;
  transcription?: (id: string, context: SdkContext) => TranscriptionModelV4;
  rules: VendorRules | ((model: string) => VendorRules);
  /** `asked`: a person asks for this read; for `publicCatalogs(api).warm`. */
  listModels(context: SdkContext, options: { asked: boolean }): Promise<ProviderModel[]>;
  /** Asked only when the request sets no limit itself. */
  maxOutputTokens?(model: string, context: SdkContext): Promise<number | undefined>;
  /** Uses `checkKey`. */
  check(context: SdkContext): Promise<void>;
}

/** The router gives a provider this long for its whole list. */
const LIST_TIME = 10_000;

/** The provider of a vendor that an AI SDK package speaks to. */
export function createAiSdkProvider(
  api: AthenaPluginApi,
  options: AiSdkProviderOptions,
): PluginProvider {
  const { id, address, language, embedding, image, speech, transcription } = options;
  const supports = supportedBy(options);
  const responses =
    language &&
    ((call: VendorCall) =>
      answerResponses(call, {
        ...options,
        language,
      } satisfies LanguageOptions));
  const answers: Partial<Record<RequestKind, (call: VendorCall) => Promise<Response>>> = {
    ...(responses && {
      responses,
      chat: (call) => answerChat(call, responses),
    }),
    ...(embedding && {
      embeddings: (call) => answerEmbeddings(call, embedding),
    }),
    ...(image && { image: (call) => answerImage(call, image) }),
    ...(speech && { speech: (call) => answerSpeech(call, speech) }),
    ...(transcription && {
      transcribe: (call) => answerTranscription(call, { model: transcription }),
    }),
  };
  const linkFor = async (account: PluginAccount, signal: AbortSignal) =>
    linkTo({
      account,
      settings: await account.settings.get(),
      address,
      send: api.fetch,
      signal,
    });

  return {
    id,
    supports,
    // There are no connections that keep a list, so `stored` changes nothing;
    // the host keeps the list itself.
    async listModels(account, asked) {
      const link = await linkFor(account, AbortSignal.timeout(LIST_TIME));
      try {
        return await options.listModels(link.context, {
          asked: asked?.asked === true,
        });
      } catch (error) {
        if (error instanceof PartialModelCatalogError) throw error;
        throw safeError(error, link.failures);
      }
    },
    async validateSettings({ settings, fetch: send }, account) {
      const link = linkTo({ account, settings, address, send });
      try {
        await options.check(link.context);
      } catch (error) {
        if (error instanceof PluginSettingsError) throw error;
        throw safeError(error, link.failures);
      }
    },
    async call({ account, ...call }) {
      const answer = answers[call.kind];
      if (!answer) throw new Error("unsupported_request_kind");
      return answerCall(api.log, id, call, (signal) => linkFor(account, signal), answer);
    },
  };
}

function supportedBy(options: AiSdkProviderOptions): RequestKind[] {
  return [
    ...(options.language ? (["responses", "chat"] as const) : []),
    ...(options.embedding ? (["embeddings"] as const) : []),
    ...(options.image ? (["image"] as const) : []),
    ...(options.speech ? (["speech"] as const) : []),
    ...(options.transcription ? (["transcribe"] as const) : []),
  ];
}
