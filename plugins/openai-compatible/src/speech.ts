import type { PluginAccount } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  SpeechError,
  type HearFileCall,
  type HeardFile,
  type SpeechMethods,
  type Voice,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../../../shared/record";
import { answered } from "../../../shared/speech/failures";
import { soundOfWav } from "../../../shared/speech/wav";
import { baseOf, endpoint, jsonPost, type Connections } from "./connections";

/** A server that lists no voices is left to take the one it has. */
const OWN_VOICE: Voice = { id: "athena-server-default", name: "Default" };

/** Whisper keeps the end of a longer hint, where the least important are. */
const HINT_LENGTH = 200;

/** Servers go by the name of the file. */
const ENDINGS: Readonly<Record<string, string>> = {
  "application/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/opus": "ogg",
  "audio/vnd.wave": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/x-flac": "flac",
};

type Send = ReturnType<Connections["sendFor"]>;

export function createSpeech(
  connections: Connections,
): Pick<Required<SpeechMethods<{ account: PluginAccount }>>, "hearFile" | "speak" | "voices"> {
  async function ask(
    { account, instanceId }: { account: PluginAccount; instanceId?: string },
    path: string,
    init: Parameters<Send>[1],
  ): Promise<Response> {
    const instance = await connections.find(account, instanceId);
    const send = connections.sendFor(account, instance);
    return send(endpoint(baseOf(instance.settings), path), init);
  }

  /** Not every server that speaks the format hears or speaks. */
  const asked = (request: Promise<Response>) =>
    answered(
      request.then(async (response) => {
        if (!missing(response)) return response;
        await response.body?.cancel();
        throw new SpeechError("unsupported", String(response.status));
      }),
    );

  return {
    async hearFile(call) {
      const { signal } = call;
      const body = await recordingForm(call);
      const response = await asked(
        ask(call, "/audio/transcriptions", { method: "POST", body, signal }),
      );
      const { text } = record(await response.json().catch(() => undefined));
      if (typeof text !== "string") throw new SpeechError("refused", "no text");
      return { text: text.trim() } satisfies HeardFile;
    },

    async speak(call) {
      const { model, text: input, voice, speed, signal } = call;
      const response = await asked(
        ask(
          call,
          "/audio/speech",
          jsonPost(
            {
              model,
              input,
              ...(voice !== OWN_VOICE.id && { voice }),
              // Its head has the rate, which the format does not settle.
              response_format: "wav",
              ...(speed !== undefined && { speed }),
            },
            signal,
          ),
        ),
      );
      const sound = soundOfWav(new Uint8Array(await response.arrayBuffer()));
      return new Blob([sound as BlobPart]).stream();
    },

    async voices(call) {
      const { signal } = call;
      // Not in OpenAI's format, but several servers have it, each its own way.
      const response = await ask(call, "/audio/voices", { signal }).catch((error: unknown) =>
        answered(Promise.reject(error)),
      );
      if (missing(response)) {
        await response.body?.cancel();
        return [OWN_VOICE];
      }
      const { voices } = record(
        await (await answered(Promise.resolve(response))).json().catch(() => undefined),
      );
      const found = (Array.isArray(voices) ? voices : []).flatMap(voiceOf);
      return found.length > 0 ? found : [OWN_VOICE];
    },
  };
}

const missing = ({ status }: Response) => status === 404 || status === 405;

function voiceOf(value: unknown): Voice[] {
  const { id, name } = typeof value === "string" ? { id: value } : record(value);
  const known = [id, name].filter((one): one is string => typeof one === "string" && one !== "");
  return known.length > 0 ? [{ id: known[0]!, name: known.at(-1)! }] : [];
}

async function recordingForm({
  model,
  file,
  languages,
  words,
  speakers,
}: HearFileCall): Promise<FormData> {
  if (speakers) throw new SpeechError("unsupported", "speakers");
  const type = file.mimeType.split(";")[0]!.trim().toLowerCase();
  if (!/^(audio|video)\/|^application\/ogg$/.test(type))
    throw new SpeechError("unsupported", "file type");
  const form = new FormData();
  form.set("model", model);
  form.set("response_format", "json");
  // It takes one, and hears the others worse for it.
  if (languages.length === 1) form.set("language", new Intl.Locale(languages[0]!).language);
  const hint = hintOf(words);
  if (hint) form.set("prompt", hint);
  const sound = await new Response(file.read()).arrayBuffer();
  const ending = ENDINGS[type] ?? type.split("/")[1]!;
  form.set("file", new File([sound], `recording.${ending}`, { type }));
  return form;
}

function hintOf(words: readonly string[]): string {
  let hint = "";
  for (const word of words) {
    const longer = hint ? `${hint}, ${word}` : word;
    if (longer.length > HINT_LENGTH) break;
    hint = longer;
  }
  return hint;
}
