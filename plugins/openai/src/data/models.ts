import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

// The vendor's list has ids alone, so what hears is written down here
// (2026-12-24). The first is the one that writes while a person speaks:
// https://developers.openai.com/api/docs/guides/realtime-transcription
// The other takes files of 25 MB, and tells neither speakers nor times:
// https://developers.openai.com/api/docs/guides/speech-to-text
//
// Left out: the older models that hear, which stop on 2027-02-26, and all that
// read aloud, which stop on 2027-01-06. What replaces those is a model for
// conversation that "may not match your text word for word":
// https://developers.openai.com/api/docs/deprecations
export const SPEECH_MODELS: readonly ProviderModel[] = [
  {
    id: "gpt-live-transcribe",
    kinds: ["hearLive"],
    capabilities: {
      speech: { hearLive: { partials: true, mixedLanguages: true } },
    },
  },
  {
    id: "gpt-transcribe",
    kinds: ["hearFile"],
    capabilities: {
      speech: { hearFile: { maxBytes: 25_000_000, speakersUpToSeconds: 0 } },
    },
  },
];
