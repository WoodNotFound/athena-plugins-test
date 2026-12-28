import {
  SpeechError,
  type HearFileCall,
  type HeardFile,
  type HearLiveCall,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { LiveWire } from "../../../shared/speech/live-socket";
import { HEARD_LOCALES, MOST_WORDS } from "./data/speech";

/**
 * The vendor's code for each language, in the same script if not the same
 * place. None at all when the likeliest has none: it leans towards those it is
 * told of, and finds the language by itself when told nothing.
 */
function languageCodes(languages: readonly string[]): string[] {
  const known = HEARD_LOCALES.map((code) => ({
    code,
    locale: new Intl.Locale(code).maximize(),
  }));
  const codes = languages.map((tag) => {
    const { language, script, region } = new Intl.Locale(tag).maximize();
    const near = known.filter(
      ({ locale }) => locale.language === language && locale.script === script,
    );
    const found = near.find(({ locale }) => locale.region === region);
    return (found ?? near[0])?.code;
  });
  if (!codes[0]) return [];
  return [...new Set(codes.filter((code) => code !== undefined))];
}

const vocabulary = (words: readonly string[]) =>
  words.filter((word) => word.trim()).slice(0, MOST_WORDS);

export function liveSetup({
  model,
  languages,
  words,
}: Pick<HearLiveCall, "model" | "languages" | "words">): string {
  return JSON.stringify({
    setup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ["TEXT"] },
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      inputAudioTranscription: {
        languageCodes: languageCodes(languages),
        customVocabulary: vocabulary(words),
      },
    },
  });
}

const input = (what: object) => JSON.stringify({ realtimeInput: what });

/** `send` is for the word that speech begins, which goes before any sound. */
export function liveWire(send: (message: string) => void): LiveWire {
  let settled = "";
  let guessed = "";
  let ended = false;
  return {
    audio: (sound) =>
      input({
        audio: {
          data: Buffer.from(sound).toString("base64"),
          mimeType: "audio/pcm;rate=16000",
        },
      }),
    end() {
      ended = true;
      return [input({ activityEnd: {} })];
    },
    read({ setupComplete, serverContent }) {
      if (setupComplete) {
        send(input({ activityStart: {} }));
        return { type: "ready" };
      }
      const { interimInputTranscription, inputTranscription, turnComplete } = record(serverContent);
      if (inputTranscription) {
        settled += textOf(inputTranscription);
        guessed = "";
      } else if (interimInputTranscription) guessed = textOf(interimInputTranscription);
      const text = (settled + guessed).trim();
      if (ended && turnComplete === true) return { type: "final", text };
      return inputTranscription || interimInputTranscription
        ? { type: "partial", text }
        : undefined;
    },
  };
}

function textOf(transcription: unknown): string {
  const { text } = record(transcription);
  return typeof text === "string" ? text : "";
}

/** What the vendor calls the types of sound it takes. */
const TYPES: Readonly<Record<string, string>> = {
  "audio/aac": "audio/aac",
  "audio/aiff": "audio/aiff",
  "audio/flac": "audio/flac",
  "audio/x-flac": "audio/flac",
  "audio/m4a": "audio/m4a",
  "audio/mp4": "audio/m4a",
  "audio/x-m4a": "audio/m4a",
  "audio/mp3": "audio/mp3",
  "audio/mpeg": "audio/mpeg",
  "application/ogg": "audio/ogg",
  "audio/ogg": "audio/ogg",
  "audio/opus": "audio/opus",
  "audio/wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/webm": "audio/webm",
};

export async function recordingBody({
  model,
  file,
  languages,
  words,
  speakers,
}: HearFileCall): Promise<object> {
  const type = file.mimeType.split(";")[0]!.trim().toLowerCase();
  const mimeType = TYPES[type];
  if (!mimeType) throw new SpeechError("unsupported", type);
  const sound = await new Response(file.read()).arrayBuffer();
  return {
    model,
    input: [
      {
        type: "audio",
        data: Buffer.from(sound).toString("base64"),
        mime_type: mimeType,
      },
    ],
    generation_config: {
      transcription_config: {
        language_codes: languageCodes(languages),
        custom_vocabulary: vocabulary(words),
        mode: {
          type: "verbatim",
          ...(speakers && {
            diarization_mode: "speaker",
            timestamp_granularities: ["word"],
          }),
        },
      },
    },
  };
}

const list = (value: unknown) => (Array.isArray(value) ? value : []).map(record);

export function heardIn(answer: unknown, speakers: boolean): HeardFile {
  const { status, steps } = record(answer);
  if (status !== "completed")
    throw new SpeechError("refused", typeof status === "string" ? status : "no text");
  const written = list(steps)
    .filter(({ type }) => type === "model_output")
    .flatMap(({ content }) => list(content))
    .map(({ text, annotations }) => ({
      text: typeof text === "string" ? text : "",
      words: list(annotations).filter(({ type }) => type === "word_info"),
    }));
  const code = written
    .flatMap(({ words }) => words)
    .map(({ language_code }) => language_code)
    .find((one) => typeof one === "string" && one !== "");
  return {
    text: written
      .map(({ text }) => text)
      .join("")
      .trim(),
    ...(typeof code === "string" && {
      language: new Intl.Locale(code).language,
    }),
    ...(speakers && {
      segments: written.flatMap(({ text, words }) => sentences(text, words)),
    }),
  };
}

const secondsOf = (offset: unknown) => (typeof offset === "string" ? Number.parseFloat(offset) : 0);

/** Words put together until the sentence ends or another person speaks. */
function sentences(text: string, words: readonly Record<string, unknown>[]) {
  let from = 0;
  const placed = words.map((word) => {
    const said = textOf(word);
    const at = Math.max(from, text.indexOf(said, from));
    from = at + said.length;
    return { ...word, at };
  });
  const found: {
    start: number;
    end: number;
    text: string;
    speaker?: string;
  }[] = [];
  let ended = true;
  placed.forEach((word: Record<string, unknown> & { at: number }, i) => {
    // With the signs and the space after it.
    const said = text.slice(word.at, placed[i + 1]?.at);
    const speaker = typeof word.speaker === "string" ? word.speaker : undefined;
    const current = found.at(-1);
    if (current && !ended && current.speaker === speaker) {
      current.text += said;
      current.end = secondsOf(word.end_offset);
    } else
      found.push({
        start: secondsOf(word.start_offset),
        end: secondsOf(word.end_offset),
        text: said,
        ...(speaker && { speaker }),
      });
    ended = /[.!?。！？…]["'”’」』)）]*$/u.test(said.trim());
  });
  return found.map((one) => ({ ...one, text: one.text.trim() }));
}
