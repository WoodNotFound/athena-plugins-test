import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

// The vendor's list says of no model that it hears or speaks, so those that do
// are written down here, with what the documentation gives (2026-12-24):
// https://aistudio.google.com/docs/live-api/live-transcribe
// https://aistudio.google.com/docs/transcribe
// https://aistudio.google.com/docs/speech-generation
//
// Left out: the older models that speak. They read a direction aloud, and stop
// on 2027-01-30: https://aistudio.google.com/docs/deprecations

/** The codes that may be named. It hears more languages than it lists. */
export const HEARD_LOCALES: readonly string[] = (
  "af-ZA am-ET ar-EG as-IN az-AZ be-BY bg-BG bn-BD " +
  "bn-IN bs-BA ca-ES ceb cmn-Hans-CN cs-CZ da-DK " +
  "de-DE el-GR en-US en-GB en-IN es-419 es-US et-EE " +
  "fa-IR fi-FI fil-PH fr-FR gl-ES gu-IN ha-NG he-IL " +
  "hi-IN hr-HR hu-HU hy-AM id-ID is-IS it-IT ja-JP " +
  "jv-ID ka-GE kea-CV kk-KZ km-KH kn-IN ko-KR ky-KG " +
  "ln-CD lt-LT lv-LV mk-MK ml-IN mn-MN mr-IN ms-MY " +
  "mt-MT my-MM nb-NO ne-NP nl-NL or-IN pa-IN " +
  "pa-Guru-IN pl-PL pt-BR pt-PT ro-RO ru-RU rup-BG " +
  "sd-Arab-IN sk-SK sl-SI sr-RS sv-SE sw-KE te-IN " +
  "tg-TJ th-TH tr-TR uk-UA uz-UZ vi-VN yue-Hant-HK"
).split(" ");

const SPOKEN = (
  "ace af ak am ar arz as awa az ban be bg bho bjn bn bs bug ca ceb ckb cs " +
  "da de el en es et eu fa fil fr fuv gl gu ha he hi hne hr ht hu hy id ilo " +
  "is it ja jv ka kam kg ki kk km kn ko ks ky lg ln lo lus lv mag mai min mk " +
  "ml mn mni mr ms mt nb ne nl nn nso ny or pa pl ps pt ro ru rw sat si sk " +
  "sr ta te tr uz vi yue zh"
).split(" ");
/** What only the larger of the two speaks. */
const SPOKEN_BY_THE_LARGER = (
  "ba bem crh dyu dz fi gn ig kab lb lt ltg my oc pag sd sl so sq ss st sv " + "sw tg th ti ug"
).split(" ");

export const MOST_WORDS = 1000;

export const SPEECH_MODELS: readonly ProviderModel[] = [
  {
    id: "gemini-transcribe-live-1",
    kinds: ["hearLive"],
    capabilities: {
      speech: {
        hearLive: { partials: true, mixedLanguages: true, words: MOST_WORDS },
      },
    },
  },
  {
    id: "gemini-transcribe-1",
    kinds: ["hearFile"],
    capabilities: {
      speech: {
        hearFile: {
          // A request may have 20 MB, and sound within it grows by a third.
          maxBytes: 14_000_000,
          // Longer ones are to be asked for again and again until they are done.
          maxSeconds: 60 * 60,
          speakersUpToSeconds: 15 * 60,
          words: MOST_WORDS,
        },
      },
    },
  },
  {
    id: "gemini-3.8-flash-tts",
    kinds: ["speak"],
    capabilities: {
      speech: {
        speak: {
          streams: true,
          direction: true,
          languages: [...SPOKEN, ...SPOKEN_BY_THE_LARGER],
        },
      },
    },
  },
  {
    id: "gemini-3.8-flash-lite-tts",
    kinds: ["speak"],
    capabilities: {
      speech: { speak: { streams: true, direction: true, languages: SPOKEN } },
    },
  },
];
