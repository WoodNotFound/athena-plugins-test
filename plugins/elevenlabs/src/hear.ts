import {
  SpeechError,
  type HearFileCall,
  type HeardFile,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import type { SpeechFailure } from "../../../shared/speech/failures";
import type { LiveWire } from "../../../shared/speech/live-socket";
import { record } from "../../../shared/record";
import { followsLanguages, takesLanguages } from "./data/models";

const RATE = 16_000;
/** The vendor refuses to settle a text of less than 0.3 s of sound. */
const SHORTEST_BYTES = RATE;

/** More than these are charged as if each recording lasted 20 s. */
const MOST_WORDS = 100;
/** Of all words together, while a person speaks. */
const MOST_CHARACTERS = 1000;

/** The first words that fit; the vendor refuses all for one that does not. */
function keyterms(words: readonly string[], most = Infinity): string[] {
  let characters = 0;
  return words
    .filter(
      (word) => word.length <= 50 && !/[<>{}[\]\\]/.test(word) && word.split(/\s+/).length <= 5,
    )
    .slice(0, MOST_WORDS)
    .filter((word) => (characters += word.length) <= most);
}

/** The vendor knows languages without their region or script. */
const plain = (languages: readonly string[]) => [
  ...new Set(languages.map((tag) => new Intl.Locale(tag).language)),
];

export function liveAddress(call: {
  model: string;
  languages: readonly string[];
  words: readonly string[];
}): string {
  const url = new URL("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
  const { searchParams } = url;
  searchParams.set("model_id", call.model);
  searchParams.set("audio_format", `pcm_${RATE}`);
  searchParams.set("commit_strategy", "manual");
  const [first, ...others] = plain(call.languages);
  if (others.length > 0 && followsLanguages(call.model)) searchParams.set("multilang_mode", "true");
  else if (first) {
    searchParams.set("language_code", first);
    for (const other of others) searchParams.append("secondary_languages", other);
  }
  for (const word of keyterms(call.words, MOST_CHARACTERS)) searchParams.append("keyterms", word);
  return url.href;
}

const LIVE_FAILURES: Readonly<Record<string, SpeechFailure>> = {
  auth_error: "key_rejected",
  quota_exceeded: "quota",
  rate_limited: "quota",
  error: "unreachable",
  queue_overflow: "unreachable",
  resource_exhausted: "unreachable",
  session_time_limit_exceeded: "unreachable",
  transcriber_error: "unreachable",
  chunk_size_exceeded: "refused",
  commit_throttled: "refused",
  input_error: "refused",
  insufficient_audio_activity: "refused",
  invalid_request: "refused",
  unaccepted_terms: "refused",
};

export function liveWire(): LiveWire {
  let ended = false;
  let settled = "";
  const chunk = (sound: Uint8Array, commit: boolean) =>
    JSON.stringify({
      message_type: "input_audio_chunk",
      audio_base_64: Buffer.from(sound).toString("base64"),
      commit,
      sample_rate: RATE,
    });
  return {
    audio: (sound) => chunk(sound, false),
    end(bytes) {
      ended = true;
      const silence = new Uint8Array(Math.max(0, SHORTEST_BYTES - bytes));
      return [chunk(silence, true)];
    },
    read({ message_type, text }) {
      if (message_type === "session_started") return { type: "ready" };
      const whole = settled + (typeof text === "string" ? text : "");
      if (message_type === "partial_transcript") return { type: "partial", text: whole };
      if (message_type === "committed_transcript") {
        if (ended) return { type: "final", text: whole };
        // It settles a long text by itself, and goes on.
        settled = `${whole} `;
        return { type: "partial", text: whole };
      }
      const code = typeof message_type === "string" && LIVE_FAILURES[message_type];
      if (code) throw new SpeechError(code, message_type as string);
      return undefined;
    },
  };
}

export async function recordingForm({
  model,
  file,
  languages,
  words,
  speakers,
}: HearFileCall): Promise<FormData> {
  const form = new FormData();
  form.set("model_id", model);
  form.set("tag_audio_events", "false");
  form.set("diarize", String(speakers));
  const [first, ...others] = plain(languages);
  // A model that takes one language alone finds out by itself which of
  // several it hears.
  if (first && (!others.length || takesLanguages(model))) form.set("language_code", first);
  if (takesLanguages(model))
    for (const other of others) form.append("secondary_language_codes", other);
  for (const word of keyterms(words)) form.append("keyterms", word);
  const sound = await new Response(file.read()).arrayBuffer();
  form.set("file", new File([sound], "recording", { type: file.mimeType }));
  return form;
}

export function heardIn(answer: unknown, speakers: boolean): HeardFile {
  const { text, language_code, words } = record(answer);
  if (typeof text !== "string") throw new SpeechError("refused", "no text");
  return {
    text: text.trim(),
    ...(typeof language_code === "string" && {
      language: new Intl.Locale(language_code).language,
    }),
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
  let ended = true;
  for (const { text, start, end, speaker_id } of words.map(record)) {
    if (typeof text !== "string") continue;
    const speaker = typeof speaker_id === "string" ? speaker_id : undefined;
    const current = found.at(-1);
    if (!text.trim()) {
      if (current && !ended) current.text += text;
      continue;
    }
    if (typeof start !== "number" || typeof end !== "number") {
      if (current) current.text += text;
    } else if (!current || ended || current.speaker !== speaker)
      found.push({ start, end, text, ...(speaker && { speaker }) });
    else {
      current.text += text;
      current.end = end;
    }
    ended = /[.!?。！？…]["'”’」』)）]*$/u.test(text);
  }
  return found.map((one) => ({ ...one, text: one.text.trim() }));
}
