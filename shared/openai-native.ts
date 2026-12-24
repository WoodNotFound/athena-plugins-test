import {
  PluginSettingsError,
  type AthenaPluginApi,
  type PluginAccount,
  type PluginFetchInit,
  type PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { imageEditForm } from "@phi-ai/athena-plugin-sdk/image-generation";
import type { RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";
import { checkKey } from "./check-key";
import { record } from "./record";
import { handedOn } from "./refusal";

export const nativeKinds = ["responses", "chat", "embeddings", "images", "images.edit"] as const;
const nativeEndpoints = {
  responses: "/responses",
  chat: "/chat/completions",
  embeddings: "/embeddings",
  images: "/images/generations",
  "images.edit": "/images/edits",
  speech: "/audio/speech",
} as const;

type NativeKind = keyof typeof nativeEndpoints;
type Target = (account: PluginAccount, path: string) => Parameters<AthenaPluginApi["fetch"]>[0];
type Secret = NonNullable<PluginFetchInit["secret"]>;

export const azureKey = {
  key: "apiKey",
  in: "header",
  name: "api-key",
} as const;

/** The models probe must answer 200. checkKey normally accepts any 2xx or 429. */
export function checkModelsKey(send: () => Promise<Response>): Promise<void> {
  return checkKey(send, {
    accepts(status, body) {
      if (status === 200) return true;
      if ((status >= 200 && status < 300) || status === 429) {
        let message: unknown;
        try {
          message = record(record(JSON.parse(body)).error).message;
        } catch {
          /* No structured vendor detail. */
        }
        throw new PluginSettingsError(
          "vendor_refused",
          typeof message === "string" ? message : undefined,
        );
      }
      return false;
    },
  });
}

export function nativeCall(
  api: AthenaPluginApi,
  target: Target,
  secret: Secret,
  supports: readonly RequestKind[],
  speechVoice?: (voice: unknown, model: string) => string,
) {
  return async (call: PluginProviderCall): Promise<Response> => {
    call.signal.throwIfAborted();
    if (!supports.includes(call.kind)) throw new Error("unsupported_request_kind");
    const kind = call.kind as NativeKind;
    const body = { ...record(call.body), model: call.model } as Record<string, unknown>;
    if (kind === "embeddings") body.dimensions = 1024;
    if (kind === "speech" && speechVoice) body.voice = speechVoice(body.voice, call.model);
    const headers = new Headers({ "content-type": "application/json" });
    let encoded: string | Uint8Array = JSON.stringify(body);
    if (kind === "images.edit") {
      const form = await imageEditForm(body);
      headers.set("content-type", form.contentType);
      encoded = new Uint8Array(form.body);
    }
    const response = await api.fetch(target(call.account, nativeEndpoints[kind]), {
      account: call.account,
      secret,
      method: "POST",
      headers,
      body: encoded as BodyInit,
      signal: call.signal,
    });
    if (!response.ok) return handedOn(response);
    // OpenAI can label raw speech as application/octet-stream. The speech
    // caller needs the actual audio type and, for PCM, its sample shape.
    if (kind === "speech" && response.body) {
      const format = body.response_format ?? "mp3";
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim();
      const binary = mediaType === "application/octet-stream" || !mediaType;
      if (
        (format === "pcm" && (binary || mediaType === "audio/pcm")) ||
        (format === "mp3" && binary)
      ) {
        const headers = new Headers(response.headers);
        headers.set(
          "content-type",
          format === "pcm" ? "audio/pcm;rate=24000;channels=1" : "audio/mpeg",
        );
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
    }
    return response;
  };
}
