import type { TranscriptionModelV4 } from "@ai-sdk/provider";

import type { SdkContext } from "./fetch";
import { answered, fieldsOf, invalid, sentWith } from "./media";
import type { VendorCall } from "./responses";

const MEDIA_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  opus: "audio/ogg",
};

/** Athena sends a recording in a Chat request, and reads the text as its answer. */
export async function answerTranscription(
  call: VendorCall,
  options: { model(id: string, context: SdkContext): TranscriptionModelV4 },
): Promise<Response> {
  const { data, format } = recordingIn(call.body);
  const { text, warnings } = await options.model(call.model, call.link.context).doGenerate({
    ...sentWith(call),
    audio: data,
    mediaType: MEDIA_TYPES[format] ?? `audio/${format}`,
  });
  answered(call, warnings);
  return Response.json({
    id: `chatcmpl_${crypto.randomUUID().replaceAll("-", "")}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: call.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
  });
}

function recordingIn(body: unknown): { data: string; format: string } {
  const { messages } = fieldsOf(body);
  const parts = (Array.isArray(messages) ? messages : []).flatMap((message) =>
    Array.isArray(message?.content) ? message.content : [],
  );
  const audio = parts.find((part) => part?.type === "input_audio")?.input_audio;
  if (typeof audio?.data !== "string" || typeof audio.format !== "string")
    invalid("the request has no input_audio");
  return { data: audio.data, format: audio.format.toLowerCase() };
}
