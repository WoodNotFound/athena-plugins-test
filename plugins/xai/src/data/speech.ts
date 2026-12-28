import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

// The vendor's list of models is not said to have those for speech, so they are
// written down here, with what its documentation gives (2026-12-24):
// https://docs.x.ai/developers/model-capabilities/audio/speech-to-text
// https://docs.x.ai/developers/model-capabilities/audio/text-to-speech

/** What it can be told to listen for. It names more than 38, and lists these. */
export const HEARD_LANGUAGES: readonly string[] = (
  "ar ar-AE ar-SA bg bs ca cs da de el en " +
  "es es-ES fa fi fil fr hi hr hu id it " +
  "ja ko mk ms nb nl pl pt pt-PT ro ru " +
  "sk sv th tr uk ur vi yue zh"
).split(" ");

export const SPOKEN_LANGUAGES: readonly string[] = (
  "ar-AE ar-EG ar-SA bn de en es-ES es-MX fr " + "hi id it ja ko pt-BR pt-PT ru tr vi zh"
).split(" ");

const MOST_BYTES = 500_000_000;

export const SPEECH_MODELS: readonly ProviderModel[] = [
  {
    id: "grok-voice-transcribe-2.0",
    kinds: ["hearLive", "hearFile"],
    capabilities: {
      speech: {
        hearLive: {
          partials: true,
          mixedLanguages: true,
          languages: HEARD_LANGUAGES,
          words: 100,
        },
        hearFile: {
          maxBytes: MOST_BYTES,
          // It tells speakers apart in all it takes, and limits the size alone:
          // this is how long the largest file lasts at 16 kHz, uncompressed.
          speakersUpToSeconds: MOST_BYTES / 32_000,
          languages: HEARD_LANGUAGES,
          words: 100,
        },
      },
    },
  },
  {
    // The vendor has one model that speaks and no name for it: this one is
    // Athena's, and is never sent.
    id: "text-to-speech",
    label: "Text to Speech",
    kinds: ["speak"],
    capabilities: {
      speech: {
        // No `direction`: it takes only tags from a short list of its own, and
        // plain words cannot be turned into those without losing some.
        speak: {
          streams: true,
          speed: { min: 0.7, max: 1.5 },
          languages: SPOKEN_LANGUAGES,
        },
      },
    },
  },
];
