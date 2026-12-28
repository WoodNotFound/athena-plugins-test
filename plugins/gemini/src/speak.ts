import { jsonSchema, parseJsonEventStream } from "@ai-sdk/provider-utils";
import { SpeechError, type Sound, type SpeakCall } from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import type { SpeechFailure } from "../../../shared/speech/failures";

/** The vendor's codes, which also come in the middle of the sound. */
export const FAILURES: Readonly<Record<string, SpeechFailure>> = {
  authentication: "key_rejected",
  permission_denied: "key_rejected",
  payment_required: "quota",
  quota_exceeded: "quota",
  rate_limit_exceeded: "quota",
  too_many_requests: "quota",
  api_error: "unreachable",
  deadline_exceeded: "unreachable",
  gateway_timeout: "unreachable",
  service_unavailable: "unreachable",
  language: "unsupported",
};

export function speechBody({
  model,
  text,
  voice,
  direction,
}: Pick<SpeakCall, "model" | "text" | "voice" | "direction">): object {
  return {
    model,
    stream: true,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            // What is in angle brackets is acted out, not read.
            text: text.replace(/<+([^<>]*)>+/g, "($1)"),
            ...(direction?.trim() && {
              annotations: [{ type: "speech_metadata", style: direction }],
            }),
          },
        ],
      },
    ],
    response_format: {
      type: "audio",
      mime_type: "audio/l16",
      sample_rate: 24_000,
    },
    generation_config: { speech_config: [{ voice }] },
  };
}

export function soundIn(events: ReadableStream<Uint8Array>): Sound {
  let sounded = false;
  let whole = false;
  return parseJsonEventStream({
    stream: events,
    schema: jsonSchema({}),
  }).pipeThrough(
    new TransformStream({
      transform(event, controller) {
        if (!event.success) return;
        const { event_type, delta, error, interaction } = record(event.value);
        const { type, data } = record(delta);
        if (event_type === "step.delta" && type === "audio") {
          if (typeof data !== "string" || !data) return;
          sounded = true;
          controller.enqueue(new Uint8Array(Buffer.from(data, "base64")));
        } else if (event_type === "error") {
          const code = String(record(error).code);
          throw Object.hasOwn(FAILURES, code)
            ? new SpeechError(FAILURES[code]!, code)
            : new SpeechError("refused", code);
        } else if (event_type === "interaction.completed") {
          const { status } = record(interaction);
          if (status !== "completed") throw new SpeechError("refused", String(status));
          if (!sounded) throw new SpeechError("refused", "no sound");
          whole = true;
        }
      },
      flush() {
        if (!whole) throw new SpeechError("unreachable", "broken off");
      },
    }),
  );
}
