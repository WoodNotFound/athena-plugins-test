import { SpeechError, type SpeakCall } from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { SpeechFailure } from "../../../shared/speech/failures";
import { FAILURES, failed, languageCodes } from "./vendor";

// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-http-api

/** Those a hint helps with; Mandarin and English need none. */
const HINTED = "fr de ja ko ru pt th id vi es it ms fil ar".split(" ");

export const SPEAKING_FAILURES: Readonly<Record<string, SpeechFailure>> = {
  ...FAILURES,
  // What it answers to a voice that the model does not have.
  InvalidParameter: "unsupported",
};

export function speakingRequest({
  model,
  voice,
  text,
  speed,
  direction,
  languages,
}: SpeakCall): object {
  // The languages are the person's, not the text's. A wrong hint makes it
  // sound odd, so one is given only to a person of a single language.
  const hint = languages.length === 1 ? languageCodes(languages, HINTED) : [];
  return {
    model,
    input: {
      // Words in square brackets are acted, not read.
      text: text.replaceAll("[", "(").replaceAll("]", ")"),
      voice,
      format: "pcm",
      sample_rate: 24_000,
      ...(speed !== undefined && { rate: speed }),
      ...(direction?.trim() && { instruction: direction.trim() }),
      ...(hint.length > 0 && { language_hints: hint }),
    },
  };
}

/** The error of `JSON.parse` repeats what it read, and goes into the log. */
function parsed(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new SpeechError("unreachable", "broken event");
  }
}

/** The sound in the vendor's server-sent events, each of which is one line. */
export function soundIn(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let rest = "";
  let whole = false;
  const read = (line: string, out: TransformStreamDefaultController<Uint8Array>) => {
    if (!line.startsWith("data:")) return;
    const { code, output } = record(parsed(line.slice(5)));
    if (code) throw failed(code, SPEAKING_FAILURES);
    const { audio, finish_reason } = record(output);
    const { data } = record(audio);
    if (typeof data === "string" && data) out.enqueue(new Uint8Array(Buffer.from(data, "base64")));
    if (finish_reason === "stop") whole = true;
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, out) {
        const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
        rest = lines.pop()!;
        for (const line of lines) read(line, out);
      },
      flush(out) {
        read(rest, out);
        if (!whole) throw new SpeechError("unreachable", "ended early");
      },
    }),
  );
}
