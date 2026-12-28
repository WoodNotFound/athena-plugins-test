import {
  SpeechError,
  type HeardFile,
  type HearFileCall,
  type HearLiveCall,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { LiveWire } from "../../../shared/speech/live-socket";
import { heardLanguages, MOST_SECONDS, MOST_WORDS, partialsOnRequest } from "./data/models";
import { failed, languageCodes } from "./vendor";

/** The most the vendor waits in a pause before it parts a sentence. */
const LONGEST_PAUSE_MS = 6000;
/** Of 1 to 5, the weight the documentation begins with. */
const WEIGHT = 4;

/** Longer words do not fit: https://help.aliyun.com/zh/model-studio/improve-asr-accuracy */
const fits = (word: string) =>
  /^[\x20-\x7e]+$/.test(word) ? word.split(/ +/).length <= 7 : [...word].length <= 15;

const hints = ({
  model,
  languages,
  words,
}: Pick<HearLiveCall, "model" | "languages" | "words">) => {
  const known = words.filter((word) => word.trim() && fits(word));
  const codes = languageCodes(languages, heardLanguages(model), {
    fil: "tl",
    nb: "no",
    nn: "no",
  });
  return {
    ...(known.length > 0 && {
      vocabulary: Object.fromEntries(known.slice(0, MOST_WORDS).map((word) => [word, WEIGHT])),
    }),
    ...(codes.length > 0 && { language_hints: codes }),
  };
};

/**
 * One stretch as a task of the vendor's, whose first message opens it:
 * https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events
 */
export function liveTask(call: Pick<HearLiveCall, "model" | "languages" | "words">): {
  hello: string;
  wire: LiveWire;
} {
  const { model } = call;
  const task_id = crypto.randomUUID();
  const message = (action: string, payload: object) =>
    JSON.stringify({
      header: { action, task_id, streaming: "duplex" },
      payload: { ...payload, input: {} },
    });
  const sentences = new Map<unknown, string>();
  const text = () => [...sentences.values()].reduce(joined, "");

  return {
    hello: message("run-task", {
      task_group: "audio",
      task: "asr",
      function: "recognition",
      model,
      parameters: {
        format: "pcm",
        sample_rate: 16_000,
        max_sentence_silence: LONGEST_PAUSE_MS,
        ...(partialsOnRequest(model) && { intermediate_result_enabled: true }),
        ...hints(call),
      },
    }),
    wire: {
      audio: (sound) => sound,
      end: () => [message("finish-task", {})],
      read({ header, payload }) {
        const { event, error_code } = record(header);
        if (event === "task-started") return { type: "ready" };
        if (event === "task-failed") throw failed(error_code);
        if (event === "task-finished") return { type: "final", text: text() };
        if (event !== "result-generated") return undefined;
        const sentence = record(record(record(payload).output).sentence);
        if (sentence.heartbeat === true || typeof sentence.text !== "string") return undefined;
        // A later text of a sentence stands for the earlier one.
        sentences.set(sentence.sentence_id, sentence.text.trim());
        return { type: "partial", text: text() };
      },
    },
  };
}

/** Chinese and Japanese have no space between sentences. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;

const joined = (before: string, next: string) =>
  !before || !next || UNSPACED.test(before.at(-1)!) || UNSPACED.test(next[0]!)
    ? before + next
    : `${before} ${next}`;

/** https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide */
const FORMATS: Readonly<Record<string, string>> = {
  "audio/aac": "aac",
  "audio/amr": "amr",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/m4a": "m4a",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mp3": "mp3",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/vnd.wave": "wav",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

/** https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api */
export async function recordingRequest(call: HearFileCall): Promise<object> {
  const { model, file, speakers } = call;
  const type = file.mimeType.split(";")[0]!.trim().toLowerCase();
  const format = Object.hasOwn(FORMATS, type) && FORMATS[type];
  if (!format) throw new SpeechError("unsupported", "file type");
  if ((file.seconds ?? 0) > MOST_SECONDS) throw new SpeechError("unsupported", "too long");
  const sound = Buffer.from(await new Response(file.read()).arrayBuffer());
  const { language_hints, ...others } = hints(call);
  return {
    model,
    input: {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "input_audio",
              input_audio: {
                data: `data:${type};base64,${sound.toString("base64")}`,
              },
            },
          ],
        },
      ],
    },
    parameters: {
      format,
      ...others,
      ...(speakers
        ? // It takes no languages then.
          { speaker_diarization_enabled: true }
        : language_hints && { language_hints: language_hints.slice(0, 4) }),
    },
  };
}

export function heardIn(answer: unknown, speakers: boolean): HeardFile {
  const { text, sentences } = record(record(answer).output);
  if (typeof text !== "string") throw new SpeechError("refused", "no text");
  if (!speakers) return { text: text.trim() };
  return {
    text: text.trim(),
    segments: (Array.isArray(sentences) ? sentences : [])
      .map(record)
      .flatMap(({ begin_time, end_time, text, speaker_id }) =>
        typeof begin_time === "number" && typeof end_time === "number" && typeof text === "string"
          ? [
              {
                start: begin_time / 1000,
                end: end_time / 1000,
                text: text.trim(),
                ...(typeof speaker_id === "number" && {
                  speaker: String(speaker_id),
                }),
              },
            ]
          : [],
      ),
  };
}
