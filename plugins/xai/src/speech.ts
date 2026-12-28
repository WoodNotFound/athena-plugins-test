import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProvider,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { SpeechError, type Voice } from "@phi-ai/athena-plugin-sdk/model-provider";
import { bearer } from "../../../shared/bearer";
import { record } from "../../../shared/record";
import { modelList } from "../../../shared/site-provider";
import { answered } from "../../../shared/speech/failures";
import { hearOverSocket } from "../../../shared/speech/live-socket";
import { SPOKEN_LANGUAGES } from "./data/speech";
import { codeOf, heardIn, liveAddress, liveWire, recordingForm } from "./hear";

const base = "https://api.grok.com/v1";

/** The vendor answers a wrong key with the status of a wrong request. */
export function isWrongKey(status: number, body: string): boolean {
  if (status !== 400) return false;
  try {
    const error = record(JSON.parse(body));
    return (
      error.code === "invalid-argument" &&
      typeof error.error === "string" &&
      error.error.startsWith("Incorrect API key")
    );
  } catch {
    return false;
  }
}

async function sorted(request: Promise<Response>): Promise<Response> {
  const response = await request;
  const { status } = response;
  // A voice or a model it does not have.
  if (status === 404) throw new SpeechError("unsupported", "404");
  if (status === 400 && isWrongKey(status, await response.clone().text()))
    throw new SpeechError("key_rejected", "400");
  return response;
}

/**
 * Written for the vendor's own interface: its AI SDK package hands sound on only
 * when all of it is made, and does not say which voices there are.
 */
export function createXaiSpeech(api: AthenaPluginApi) {
  const ask = (account: PluginAccount, path: string, init: RequestInit) =>
    answered(sorted(api.fetch(base + path, { ...init, account, secret: bearer })));
  const voicesAt = async (account: PluginAccount, path: string, signal: AbortSignal) => {
    const { entries } = await modelList(ask(account, path, { signal }), "voices");
    return entries.flatMap(voiceOf);
  };

  return {
    async hearLive(call) {
      const { account, signal } = call;
      const Socket = await api.webSocket(base, { account, secret: bearer });
      try {
        const socket = new Socket(liveAddress(call));
        return await hearOverSocket(socket, call, liveWire());
      } catch (error) {
        // Of a refused socket only the status is known. A question that needs
        // nothing but the key fails here if it was the key.
        if (error instanceof SpeechError && error.detail === "400")
          await ask(account, "/models", { signal });
        throw error;
      }
    },

    async hearFile(call) {
      const { account, signal, speakers } = call;
      const body = await recordingForm(call);
      const response = await ask(account, "/stt", {
        method: "POST",
        body,
        signal,
      });
      return heardIn(await response.json(), speakers);
    },

    async speak({ account, text, voice, speed, languages, signal }) {
      const codes = new Set(languages.map((tag) => codeOf(tag, SPOKEN_LANGUAGES)));
      const [language] = codes;
      const response = await ask(account, "/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          // A word in brackets may be one of its tags, which it acts out.
          text: text.replace(/[[<](\/?[a-z]+(?:-[a-z]+)*)[\]>]/gi, "($1)"),
          voice_id: voice,
          // Which of several languages this text is in, it hears best itself.
          language: (codes.size === 1 && language) || "auto",
          output_format: { codec: "pcm", sample_rate: 24_000 },
          speed,
        }),
        signal,
      });
      return response.body ?? new Blob([]).stream();
    },

    async voices({ account, signal }) {
      const own = voicesAt(account, "/custom-voices?limit=1000", signal).catch((error: unknown) => {
        // Not every account may have its own, and the others are still there.
        if (error instanceof SpeechError && error.code !== "unreachable" && error.code !== "quota")
          return [];
        throw error;
      });
      const [ready, made] = await Promise.all([voicesAt(account, "/tts/voices", signal), own]);
      return [...ready, ...made];
    },
  } satisfies Partial<PluginProvider>;
}

/** Its `language` is left out: every voice speaks all that the model does. */
function voiceOf({ voice_id: id, name, gender }: Record<string, unknown>): Voice[] {
  if (typeof id !== "string" || !id) return [];
  return [
    {
      id,
      name: typeof name === "string" && name ? name : id,
      ...((gender === "female" || gender === "male") && { gender }),
    },
  ];
}
