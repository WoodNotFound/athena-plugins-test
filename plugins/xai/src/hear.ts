import {
  SpeechError,
  type HearFileCall,
  type HeardFile,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { LiveWire } from "../../../shared/speech/live-socket";
import { HEARD_LANGUAGES } from "./data/speech";

/** The vendor's code for a language: with the region, where it has one for it. */
export function codeOf(tag: string, known: readonly string[]) {
  const { language, region } = new Intl.Locale(tag);
  return [`${language}-${region}`, language].find((code) => known.includes(code));
}

type Asked = Pick<HearFileCall, "model" | "languages" | "words">;

/**
 * What a recording and a socket are asked alike. The vendor takes one language:
 * it leans towards it and still follows a change to another.
 */
function* fieldsOf({ model, languages, words }: Asked) {
  yield ["model", model] as const;
  const [language] = languages.flatMap((tag) => codeOf(tag, HEARD_LANGUAGES) ?? []);
  if (language) {
    yield ["language", language] as const;
    // Numbers in figures. It has to know the language for that.
    yield ["format", "true"] as const;
  }
  // The most it takes of words, and of characters in one.
  for (const word of words.filter(({ length }) => length <= 50).slice(0, 100))
    yield ["keyterm", word] as const;
}

export function liveAddress(call: Asked): string {
  const url = new URL("wss://api.grok.com/v1/stt");
  for (const [name, value] of [
    ...fieldsOf(call),
    ["encoding", "pcm"],
    ["sample_rate", "16000"],
    ["interim_results", "true"],
    // Athena finds the end of a sentence. This is the longest pause it can wait.
    ["endpointing", "5000"],
  ] as const)
    url.searchParams.append(name, value);
  return url.href;
}

/** Scripts without spaces between words, and their punctuation. */
const UNSPACED =
  "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\u3000-\\u303f\\uff00-\\uffef]";
const ENDS_UNSPACED = new RegExp(`${UNSPACED}$`, "u");
const STARTS_UNSPACED = new RegExp(`^${UNSPACED}`, "u");

const joined = (texts: readonly string[]) =>
  texts
    .filter((text) => text !== "")
    .reduce(
      (whole, text) =>
        whole === "" || ENDS_UNSPACED.test(whole) || STARTS_UNSPACED.test(text)
          ? whole + text
          : `${whole} ${text}`,
      "",
    );

export function liveWire(): LiveWire {
  /** The sentences that are over, and the settled pieces of the one that is not. */
  let settled = "";
  let pieces: { start: number; text: string }[] = [];
  let whole = "";
  return {
    audio: (sound) => sound,
    end: () => [JSON.stringify({ type: "audio.done" })],
    read({ type, text, start, is_final, speech_final }) {
      if (type === "transcript.created") return { type: "ready" };
      // The vendor describes the error only in words of its own.
      if (type === "error") throw new SpeechError("unreachable", "error");
      const said = typeof text === "string" ? text.trim() : "";
      if (type === "transcript.done") return { type: "final", text: said || whole };
      if (type !== "transcript.partial" || !said) return undefined;
      // A sentence that is over comes whole once more, in place of its pieces.
      const before = speech_final ? [] : pieces.filter((piece) => piece.start < (start as number));
      whole = joined([settled, ...before.map(({ text }) => text), said]);
      if (speech_final) {
        settled = whole;
        pieces = [];
      } else if (is_final) pieces = [...before, { start: start as number, text: said }];
      return { type: "partial", text: whole };
    },
  };
}

export async function recordingForm(call: HearFileCall): Promise<FormData> {
  const { file, speakers } = call;
  const form = new FormData();
  for (const [name, value] of fieldsOf(call)) form.append(name, value);
  form.set("diarize", String(speakers));
  const sound = await new Response(file.read()).arrayBuffer();
  // The vendor may not read a field that comes after this one.
  form.set("file", new File([sound], "recording", { type: file.mimeType }));
  return form;
}

export function heardIn(answer: unknown, speakers: boolean): HeardFile {
  const { text, language, words } = record(answer);
  if (typeof text !== "string") throw new SpeechError("refused", "no text");
  return {
    text: text.trim(),
    ...(typeof language === "string" &&
      language && { language: new Intl.Locale(language).language }),
    ...(speakers && { segments: sentences(Array.isArray(words) ? words : []) }),
  };
}

/** Words put together until the sentence ends or another person speaks. */
function sentences(words: readonly unknown[]) {
  const found: {
    start: number;
    end: number;
    text: string;
    speaker?: string;
  }[] = [];
  for (const { text, start, end, speaker } of words.map(record)) {
    if (typeof text !== "string" || !text.trim()) continue;
    if (typeof start !== "number" || typeof end !== "number") continue;
    const who = typeof speaker === "number" ? `speaker_${speaker}` : undefined;
    const current = found.at(-1);
    if (current && current.speaker === who && !/[.!?。！？…]["'”’」』)）]*$/u.test(current.text)) {
      current.text = joined([current.text, text.trim()]);
      current.end = end;
    } else
      found.push({
        start,
        end,
        text: text.trim(),
        ...(who && { speaker: who }),
      });
  }
  return found;
}
