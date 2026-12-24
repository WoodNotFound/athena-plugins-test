import type { SpeechModelV4 } from "@ai-sdk/provider";

import type { SdkContext } from "./fetch";
import { answered, bytesOf, fieldsOf, invalid, sentWith } from "./media";
import type { VendorCall } from "./responses";

export interface SpeechOptions {
  model(id: string, context: SdkContext): SpeechModelV4;
  voices: readonly string[];
  defaultVoice: string;
}

export async function answerSpeech(call: VendorCall, options: SpeechOptions): Promise<Response> {
  const { input, voice, instructions, response_format } = fieldsOf(call.body);
  if (typeof input !== "string" || !input) invalid("input must be a text");
  const format = response_format === "pcm" ? "pcm" : "mp3";
  const { audio, response, warnings } = await options
    .model(call.model, call.link.context)
    .doGenerate({
      ...sentWith(call),
      text: input,
      // The voice may still be the one of the provider chosen before.
      voice: options.voices.find((own) => own === voice) ?? options.defaultVoice,
      outputFormat: format,
      ...(typeof instructions === "string" && instructions && { instructions }),
    });
  answered(call, warnings);
  const bytes = bytesOf(audio);
  return new Response(bytes, {
    headers: {
      "content-type": typeOf(
        bytes,
        new Headers(response.headers as Record<string, string>).get("content-type"),
        format,
      ),
    },
  });
}

/**
 * An SDK may give another format than it was asked for, and take the sound out
 * of a JSON answer, whose type is then not the sound's.
 */
function typeOf(bytes: Buffer, stated: string | null, format: "pcm" | "mp3"): string {
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("RIFF") && start.endsWith("WAVE")) return "audio/wav";
  if (format === "mp3") return "audio/mpeg";
  return stated?.startsWith("audio/pcm") && stated.includes("rate=")
    ? stated
    : "audio/pcm;rate=24000;channels=1";
}
