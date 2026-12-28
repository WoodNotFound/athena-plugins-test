import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProvider,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type ProviderModel,
  type Voice,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { checkKey } from "../../../shared/check-key";
import { record } from "../../../shared/record";
import { modelList } from "../../../shared/site-provider";
import { createAtOnce } from "../../../shared/speech/at-once";
import { answered, type SpeechFailure } from "../../../shared/speech/failures";
import { hearOverSocket } from "../../../shared/speech/live-socket";
import { HEARING_MODELS, speedOf, takesDirection } from "./data/models";
import { tagOf } from "./direction";
import { heardIn, liveAddress, liveWire, recordingForm } from "./hear";

const base = "https://api.elevenlabs.io";
const secret = { key: "apiKey", in: "header", name: "xi-api-key" } as const;
/** 2000 voices: a list that never ends is not read forever. */
const MOST_PAGES = 20;

/** What the statuses of the vendor leave open. */
const FAILURES: Readonly<Record<string, SpeechFailure>> = {
  // It comes with the status of a wrong key.
  quota_exceeded: "quota",
  voice_not_found: "unsupported",
  text_too_long: "unsupported",
  // They come with the status of a key that may do too little.
  voice_access_denied: "unsupported",
  model_access_denied: "unsupported",
  subscription_required: "refused",
  feature_not_available: "refused",
};

/** What a free account may have made at once, by most models. */
const FEWEST_AT_ONCE = 2;

/**
 * Written for the vendor's own interface: its AI SDK package takes no words for
 * a recording, and no mixed languages while a person speaks.
 */
export function createElevenLabsProvider(api: AthenaPluginApi): PluginProvider {
  const ask = (account: PluginAccount, path: string, init: RequestInit = {}) =>
    api.fetch(base + path, { ...init, account, secret });
  const atOnce = createAtOnce({
    first: FEWEST_AT_ONCE,
    mostOf: (headers) => Number(headers.get("maximum-concurrent-requests")) || undefined,
  });

  async function speakingModels(account: PluginAccount) {
    const list = await ask(account, "/v1/models").then((response) =>
      response.ok ? response.json() : Promise.reject(new Error(`models_http_${response.status}`)),
    );
    if (!Array.isArray(list)) throw new Error("invalid_model_list");
    return list.map(record).flatMap((item): ProviderModel[] => {
      const { model_id: id, name, can_do_text_to_speech } = item;
      if (typeof id !== "string" || can_do_text_to_speech !== true) return [];
      const languages = (Array.isArray(item.languages) ? item.languages : [])
        .map((one) => record(one).language_id)
        .filter((one) => typeof one === "string");
      const speed = speedOf(id);
      return [
        {
          id,
          ...(typeof name === "string" && { label: name }),
          kinds: ["speak"],
          capabilities: {
            speech: {
              speak: {
                streams: true,
                ...(speed && { speed }),
                ...(takesDirection(id) && { direction: true }),
                ...(languages.length > 0 && { languages }),
              },
            },
          },
        },
      ];
    });
  }

  return {
    id: "elevenlabs",
    supports: ["hearLive", "hearFile", "speak"],

    async listModels(account) {
      const hearing = HEARING_MODELS.map(({ id, label, speech }): ProviderModel => ({
        id,
        label,
        kinds: [speech.hearLive ? "hearLive" : "hearFile"],
        capabilities: { speech },
      }));
      try {
        return [...hearing, ...(await speakingModels(account))];
      } catch {
        throw new PartialModelCatalogError(hearing);
      }
    },

    async hearLive(call) {
      const { account } = call;
      const Socket = await api.webSocket(base, { account, secret });
      return hearOverSocket(new Socket(liveAddress(call)), call, liveWire());
    },

    async hearFile(call) {
      const { account, signal, speakers } = call;
      const response = await answered(
        ask(account, "/v1/speech-to-text", {
          method: "POST",
          body: await recordingForm(call),
          signal,
        }),
        FAILURES,
      );
      return heardIn(await response.json(), speakers);
    },

    async speak({ account, model, voice, text, speed, direction, signal }) {
      const directed = takesDirection(model);
      const tag = directed && direction ? tagOf(direction) : "";
      const spoken = directed ? text.replaceAll("[", "(").replaceAll("]", ")") : text;
      const path = `/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm_24000`;
      const body = JSON.stringify({
        text: tag ? `[${tag}] ${spoken}` : spoken,
        model_id: model,
        ...(speed !== undefined && { voice_settings: { speed } }),
      });
      const response = await answered(
        atOnce(model, signal, () =>
          ask(account, path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
            signal,
          }),
        ),
        FAILURES,
      );
      return response.body ?? new Blob([]).stream();
    },

    async voices({ account, signal }) {
      const voices: Voice[] = [];
      let next = "";
      for (let page = 0; page < MOST_PAGES; page++) {
        const response = await answered(
          ask(account, `/v2/voices?page_size=100${next}`, { signal }),
          FAILURES,
        );
        const { entries, body } = await modelList(Promise.resolve(response), "voices");
        voices.push(...entries.flatMap(voiceOf));
        const token = body.next_page_token;
        if (body.has_more !== true || typeof token !== "string") break;
        next = `&next_page_token=${encodeURIComponent(token)}`;
      }
      return voices;
    },

    validateSettings: ({ fetch }, account) =>
      checkKey(() => fetch(`${base}/v1/user`, { account, secret }), {
        // A person may allow a key less than this question asks for.
        accepts: (_status, body) => body.includes('"missing_permissions"'),
      }),

    call: () => Promise.reject(new Error("unsupported_request_kind")),
  };
}

function voiceOf(item: Record<string, unknown>): Voice[] {
  const { voice_id: id, name, preview_url: sample } = item;
  if (typeof id !== "string" || !id) return [];
  const { gender } = record(item.labels);
  const verified = (Array.isArray(item.verified_languages) ? item.verified_languages : []).map(
    record,
  );
  const texts = (field: string) =>
    [
      ...new Set(
        verified.map((one) => one[field]).filter((one) => typeof one === "string" && one !== ""),
      ),
    ] as string[];
  const [accent] = texts("locale");
  const languages = texts("language");
  return [
    {
      id,
      name: typeof name === "string" && name ? name : id,
      ...((gender === "female" || gender === "male") && { gender }),
      ...(accent && { accent }),
      ...(languages.length > 0 && { languages }),
      ...(typeof sample === "string" && sample.startsWith("https://") && { sample }),
    },
  ];
}
