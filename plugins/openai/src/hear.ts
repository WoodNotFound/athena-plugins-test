import {
  SpeechError,
  type HearFileCall,
  type HeardFile,
  type HearLiveCall,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { SpeechFailure } from "../../../shared/speech/failures";
import type { LiveWire } from "../../../shared/speech/live-socket";

/** 0.1 s at 24 kHz. The vendor does not settle a text of less sound. */
const SHORTEST_BYTES = 4800;

type Asked = Pick<HearLiveCall, "languages" | "words">;

/** The codes the vendor takes: for one it does not know it refuses it all. */
const languageCodes = (languages: readonly string[]) => [
  ...new Set(
    languages.flatMap((tag) => {
      const { language, region = "" } = new Intl.Locale(tag).maximize();
      if (language === "zh" && /^(CN|TW|HK)$/.test(region)) return [`zh-${region.toLowerCase()}`];
      return language.length === 2 || language === "yue" ? [language] : [];
    }),
  ),
];

/** It refuses them all, too, for one with any of these signs. */
const keywords = (words: readonly string[]) =>
  words.filter((word) => word.trim() && !/[<>\r\n]/.test(word));

/** What a status leaves open, and what is said over a socket. */
export const FAILURES: Readonly<Record<string, SpeechFailure>> = {
  invalid_api_key: "key_rejected",
  authentication_error: "key_rejected",
  insufficient_quota: "quota",
  credit_balance_exhausted: "quota",
  organization_spend_limit_exceeded: "quota",
  organization_usage_limit_exceeded: "quota",
  project_spend_limit_exceeded: "quota",
  api_key_spend_limit_exceeded: "quota",
  rate_limit_error: "quota",
  rate_limit_exceeded: "quota",
  server_error: "unreachable",
  service_unavailable_error: "unreachable",
  // It comes with the status of a wrong key.
  unsupported_country_region_territory: "refused",
};

export function liveSession(model: string, asked: Asked): string {
  const languages = languageCodes(asked.languages);
  const words = keywords(asked.words);
  return JSON.stringify({
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24_000 },
          transcription: {
            model,
            ...(languages.length > 0 && { languages }),
            ...(words.length > 0 && { keywords: words }),
          },
          turn_detection: null,
        },
      },
    },
  });
}

const TRANSCRIPT = "conversation.item.input_audio_transcription";

export function liveWire(): LiveWire {
  let text = "";
  const append = (sound: Uint8Array) =>
    JSON.stringify({
      type: "input_audio_buffer.append",
      audio: Buffer.from(sound).toString("base64"),
    });
  return {
    audio: append,
    end: (bytes) => [
      ...(bytes < SHORTEST_BYTES ? [append(new Uint8Array(SHORTEST_BYTES - bytes))] : []),
      JSON.stringify({ type: "input_audio_buffer.commit" }),
    ],
    read({ type, delta, transcript, error }) {
      if (type === "session.updated") return { type: "ready" };
      if (type === `${TRANSCRIPT}.delta` && typeof delta === "string")
        return { type: "partial", text: (text += delta) };
      if (type === `${TRANSCRIPT}.completed`)
        return {
          type: "final",
          text: typeof transcript === "string" ? transcript : text,
        };
      if (type === "error" || type === `${TRANSCRIPT}.failed`) throw failure(record(error));
      return undefined;
    },
  };
}

function failure(error: Record<string, unknown>): SpeechError {
  const said = [error.code, error.type].filter((one) => typeof one === "string");
  const known = said.find((one) => Object.hasOwn(FAILURES, one));
  return new SpeechError(known ? FAILURES[known]! : "refused", known ?? said.at(-1));
}

/** The vendor goes by the name of the file, and takes no other types. */
const ENDINGS: Readonly<Record<string, string>> = {
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/mp3": "mp3",
  "audio/mpeg": "mp3",
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "application/ogg": "ogg",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
};

export async function recordingForm({
  model,
  file,
  languages,
  words,
}: HearFileCall): Promise<FormData> {
  const type = file.mimeType.split(";")[0]!.trim().toLowerCase();
  const ending = ENDINGS[type];
  if (!ending) throw new SpeechError("unsupported", type);
  const form = new FormData();
  form.set("model", model);
  form.set("response_format", "json");
  for (const code of languageCodes(languages)) form.append("languages[]", code);
  for (const word of keywords(words)) form.append("keywords[]", word);
  const sound = await new Response(file.read()).arrayBuffer();
  form.set("file", new File([sound], `recording.${ending}`, { type }));
  return form;
}

export function heardIn(answer: unknown): HeardFile {
  const { text, languages } = record(answer);
  if (typeof text !== "string") throw new SpeechError("refused", "no text");
  const { code } = record(Array.isArray(languages) ? languages[0] : undefined);
  return {
    text: text.trim(),
    ...(typeof code === "string" && {
      language: new Intl.Locale(code).language,
    }),
  };
}
