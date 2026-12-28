import {
  PluginSettingsError,
  type AthenaPluginApi,
  type PluginAccount,
  type PluginProvider,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  SpeechError,
  type Voice,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { record } from "../../../shared/record";
import { answered } from "../../../shared/speech/failures";
import { hearOverSocket } from "../../../shared/speech/live-socket";
import { modelsIn } from "./data/models";
import { voicesOf } from "./data/voices";
import { heardIn, liveTask, recordingRequest } from "./hear";
import { soundIn, speakingRequest, SPEAKING_FAILURES } from "./speak";
import { FAILURES, workspaceOf } from "./vendor";

const secret = bearer;
/** A list that never ends is not read forever. */
const MOST_PAGES = 50;
/** The size its documentation shows; it names no largest one. */
const VOICES_A_PAGE = 10;
const MODELS =
  "/api/v1/models?capabilities=ASR&capabilities=Realtime-ASR&capabilities=TTS&capabilities=Realtime-Text-to-Speech&page_size=100";

/** An absolute path, so what follows the host in the setting does not matter. */
const target = (account: PluginAccount, path: string) => ({
  account,
  field: "host",
  path,
});

async function workspace(account: PluginAccount) {
  const found = workspaceOf((await account.settings.get()).host);
  if (!found) throw new SpeechError("refused", "address");
  return found;
}

/**
 * Written for the vendor's own interface: the one it shares with OpenAI takes
 * no words, and gives no text while a person speaks.
 */
export function createBailianProvider(api: AthenaPluginApi): PluginProvider {
  const post = (
    account: PluginAccount,
    path: string,
    body: object,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ) =>
    api.fetch(target(account, path), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
      account,
      secret,
    });

  async function offered(account: PluginAccount): Promise<Set<unknown>> {
    const ids = new Set<unknown>();
    for (let page = 1; page <= MOST_PAGES; page++) {
      const response = await api.fetch(target(account, `${MODELS}&page_no=${page}`), {
        account,
        secret,
      });
      if (!response.ok) throw new Error(`models_http_${response.status}`);
      const { models, total } = record(record(await response.json()).output);
      if (!Array.isArray(models)) throw new Error("invalid_model_list");
      for (const { model } of models.map(record)) ids.add(model);
      if (models.length === 0 || ids.size >= Number(total)) break;
    }
    return ids;
  }

  /** The voices a person had made, which work with one model each. */
  async function ownVoices(
    account: PluginAccount,
    model: string,
    signal: AbortSignal,
  ): Promise<Voice[]> {
    const voices: Voice[] = [];
    for (let page = 0; page < MOST_PAGES; page++) {
      const response = await answered(
        post(
          account,
          "/api/v1/services/audio/tts/customization",
          {
            model: "voice-enrollment",
            input: {
              action: "list_voice",
              page_size: VOICES_A_PAGE,
              page_index: page,
            },
          },
          signal,
        ),
        FAILURES,
      );
      const { voice_list } = record(record(await response.json()).output);
      const list = Array.isArray(voice_list) ? voice_list.map(record) : [];
      for (const { voice_id: id, target_model, status } of list)
        if (typeof id === "string" && target_model === model && status === "OK")
          voices.push({ id, name: id.replace(`${model}-`, "") });
      if (list.length < VOICES_A_PAGE) break;
    }
    return voices;
  }

  return {
    id: "bailian",
    supports: ["hearLive", "hearFile", "speak"],

    async listModels(account) {
      const models = modelsIn((await workspace(account)).region);
      try {
        const ids = await offered(account);
        const listed = models.filter(({ id }) => ids.has(id));
        // It may write their names in another way: then the key decides.
        if (listed.length > 0) return listed;
      } catch {
        // The same as without the list.
      }
      throw new PartialModelCatalogError(models);
    },

    async hearLive(call) {
      const { account, audio, signal } = call;
      const { host } = await workspace(account);
      const path = "/api-ws/v1/inference";
      const Socket = await api.webSocket(target(account, path), {
        account,
        secret,
      });
      const { hello, wire } = liveTask(call);
      return hearOverSocket(new Socket(`wss://${host}${path}`), { audio, signal, hello }, wire);
    },

    async hearFile(call) {
      const response = await answered(
        post(
          call.account,
          "/api/v1/services/aigc/multimodal-generation/generation",
          await recordingRequest(call),
          call.signal,
        ),
        FAILURES,
      );
      return heardIn(await response.json().catch(() => undefined), call.speakers);
    },

    async speak(call) {
      const { account, model, voice, signal } = call;
      const { region } = await workspace(account);
      // A voice a person had made has the name of its model in front.
      if (!voice.startsWith(`${model}-`) && !voicesOf(model, region).some(({ id }) => id === voice))
        throw new SpeechError("unsupported", "voice");
      const response = await answered(
        post(
          account,
          "/api/v1/services/audio/tts/SpeechSynthesizer",
          speakingRequest(call),
          signal,
          { "x-dashscope-sse": "enable" },
        ),
        SPEAKING_FAILURES,
      );
      return soundIn(response.body ?? new Blob([]).stream());
    },

    async voices({ account, model, signal }) {
      const { region } = await workspace(account);
      const own = await ownVoices(account, model, signal).catch((error: unknown) => {
        // A key may be limited to some models, and this list counts as one.
        if (error instanceof SpeechError && error.code === "refused") return [];
        throw error;
      });
      return [...voicesOf(model, region), ...own];
    },

    async validateSettings({ settings, fetch }, account) {
      if (!workspaceOf(settings.host))
        throw new PluginSettingsError(
          "vendor_refused",
          "Enter the API Host of a workspace in China (Beijing) or Singapore. It ends in .cn-beijing.maas.aliyuncs.com or .ap-southeast-1.maas.aliyuncs.com.",
        );
      await checkKey(() =>
        fetch(target(account, "/api/v1/models?page_no=1&page_size=1"), {
          account,
          secret,
        }),
      );
    },

    call: () => Promise.reject(new Error("unsupported_request_kind")),
  };
}
