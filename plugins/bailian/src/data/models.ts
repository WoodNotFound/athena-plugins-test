import type {
  ProviderModel,
  SpeechAbilities,
  SpeechJob,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import type { Region } from "../vendor";
import { voicesOf } from "./voices";

// The vendor's list names models, not what they can do, so the newest of each
// job are written down here with what the documentation says (2026-12-24):
// https://help.aliyun.com/zh/model-studio/asr-model
// https://help.aliyun.com/zh/model-studio/tts-model
// Older ones take words only as a list made in the person's account beforehand.

/** Every language here is one the vendor hears, by its BCP 47 name. */
const HEARD =
  "zh en ja ko vi th id ms fil hi ar fr de es pt ru it nl sv da fi no nb nn el pl cs hu ro bg hr sk".split(
    " ",
  );
/** Recordings may be in these too. */
const HEARD_IN_FILES = [
  ...HEARD,
  ..."tr fa mr ml ne ky az ka hy sl sq et lv lt ca eu gl or dv as kmr tig fy ba be tt ia mhr tok".split(
    " ",
  ),
];
/**
 * Of these alone, in any mixture, the model for messages gives a text while a
 * person speaks. Told of another, it gives none:
 * https://help.aliyun.com/zh/model-studio/qwen-asr-message-client-events
 */
const HEARD_IN_MESSAGES = ["zh", "en", "ja", "ko", "pt", "es", "id"];

/** https://help.aliyun.com/zh/model-studio/improve-asr-accuracy */
export const MOST_WORDS = 2000;
/** Longer recordings are taken only from a public address. */
export const MOST_SECONDS = 5 * 60;
/** A request may have 128 MiB, and base64 makes three bytes four. */
const MOST_BYTES = 95 * 1024 * 1024;

const MESSAGE = "qwen-audio-3.1-asr-flash-message";

const FILES = "qwen-audio-3.1-asr-flash";

export const heardLanguages = (model: string): readonly string[] =>
  model === MESSAGE ? HEARD_IN_MESSAGES : model === FILES ? HEARD_IN_FILES : HEARD;

/** It gives no text while a person speaks unless it is asked to. */
export const partialsOnRequest = (model: string) => model === MESSAGE;

const speaks = { streams: true, speed: { min: 0.5, max: 2 }, direction: true };

const MODELS: ReadonlyArray<{
  id: string;
  label: string;
  speech: SpeechAbilities;
}> = [
  {
    id: "qwen-audio-3.1-asr-flash-streaming",
    label: "Qwen Audio 3.1 ASR Flash Streaming",
    speech: {
      hearLive: {
        partials: true,
        // https://help.aliyun.com/zh/model-studio/newly-released-models
        mixedLanguages: true,
        words: MOST_WORDS,
        languages: HEARD,
      },
    },
  },
  {
    id: MESSAGE,
    label: "Qwen Audio 3.1 ASR Flash Message",
    speech: {
      hearLive: {
        partials: true,
        words: MOST_WORDS,
        languages: HEARD_IN_MESSAGES,
      },
    },
  },
  {
    id: FILES,
    label: "Qwen Audio 3.1 ASR Flash",
    speech: {
      hearFile: {
        maxBytes: MOST_BYTES,
        maxSeconds: MOST_SECONDS,
        speakersUpToSeconds: MOST_SECONDS,
        words: MOST_WORDS,
        languages: HEARD_IN_FILES,
      },
    },
  },
  {
    id: "qwen-audio-3.1-tts-flash",
    label: "Qwen Audio 3.1 TTS Flash",
    speech: { speak: speaks },
  },
  {
    id: "qwen-audio-3.1-tts-plus",
    label: "Qwen Audio 3.1 TTS Plus",
    speech: { speak: speaks },
  },
];

export const modelsIn = (region: Region): ProviderModel[] =>
  MODELS.map(({ id, label, speech }) => {
    const { speak } = speech;
    const languages = [...new Set(voicesOf(id, region).flatMap((voice) => voice.languages ?? []))];
    return {
      id,
      label,
      kinds: Object.keys(speech) as SpeechJob[],
      capabilities: {
        speech: speak && languages.length > 0 ? { speak: { ...speak, languages } } : speech,
      },
    };
  });
