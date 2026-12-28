import type { SpeechAbilities } from "@phi-ai/athena-plugin-sdk/model-provider";

// The vendor's list of models has only those that speak, so those that hear are
// written down here, with the limits its documentation gives (2026-12-24):
// https://elevenlabs.io/docs/overview/capabilities/speech-to-text
const HOURS = 60 * 60;
const live = { partials: true, words: 100 } as const;
const files = {
  // It takes 5 GB, but a recording is held in memory to be sent.
  maxBytes: 500 * 1024 * 1024,
  maxSeconds: 15 * HOURS,
  speakersUpToSeconds: 15 * HOURS,
  words: 100,
} as const;

export const HEARING_MODELS: ReadonlyArray<{
  id: string;
  label: string;
  speech: SpeechAbilities;
}> = [
  {
    id: "scribe_v3_live",
    label: "Scribe v3 Live",
    speech: { hearLive: { ...live, mixedLanguages: true } },
  },
  {
    id: "scribe_v2_realtime",
    label: "Scribe v2 Realtime",
    speech: { hearLive: live },
  },
  { id: "scribe_v3", label: "Scribe v3", speech: { hearFile: files } },
  { id: "scribe_v2", label: "Scribe v2", speech: { hearFile: files } },
];

/** Only this one follows a change of language in the middle of a sentence. */
export const followsLanguages = (model: string) => model === "scribe_v3_live";

/**
 * Only this one takes a recording's second language; another refuses it:
 * https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/batch/number-and-language-options
 */
export const takesLanguages = (model: string) => model === "scribe_v3";

/** These read words in square brackets as how to say it, never aloud. */
export const takesDirection = (model: string) => /^eleven_v[34](_|$)/.test(model);

/** The documented range is of the setting that came before those models. */
export const speedOf = (model: string) =>
  /^eleven_(flash|turbo|multilingual)_/.test(model) ? { min: 0.7, max: 1.2 } : undefined;
