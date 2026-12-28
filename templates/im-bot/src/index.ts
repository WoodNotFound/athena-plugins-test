import type {
  AthenaPlugin,
  AthenaPluginApi,
  PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  ChannelCheckError,
  type BotChat,
  type ChannelContext,
  type ImChannelDriver,
  type InboundEvent,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import {
  backoff,
  blobOf,
  chatSignal,
  clipMarkdown,
  sleep,
  StatusWriter,
} from "@phi-ai/athena-plugin-sdk/im-helpers";
import manifest from "../athena-plugin.json";

/** The longest message Example Chat takes. */
const TEXT_LIMIT = 4_000;
const REQUEST_MS = 30_000;

export const plugin: AthenaPlugin = {
  manifest: manifest as unknown as PluginManifest,
  activate(api) {
    // The channel has the plugin's id.
    api.imChannels.register(api.plugin.id, exampleDriver(api.log));
  },
};

/** What Example Chat says happened. */
type Update = {
  id: number;
  chat: { id: string; direct: boolean };
  from: { id: string; username?: string };
} & (
  | {
      type: "message";
      text: string;
      files?: Array<{
        id: string;
        name: string;
        type: string;
        size: number;
        voice?: boolean;
      }>;
    }
  | { type: "press"; message: string; data: string }
);

class ExampleError extends Error {
  constructor(readonly status: number) {
    super(`Example Chat answered with status ${status}`);
  }
}

/** Asks Example Chat. Its address is one of the manifest's `hosts`. */
function client(token: string, base = "https://api.example.com") {
  return async (
    path: string,
    { signal, ...init }: { method?: string; body?: any; signal: AbortSignal },
  ): Promise<Response> => {
    const isJson = init.body !== undefined && !(init.body instanceof FormData);
    const response = await fetch(`${base}/v1${path}`, {
      ...init,
      ...(isJson && { body: JSON.stringify(init.body) }),
      headers: {
        authorization: `Bearer ${token}`,
        ...(isJson && { "content-type": "application/json" }),
      },
      // The token goes to nobody else.
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
    });
    if (!response.ok) throw new ExampleError(response.status);
    return response;
  };
}
type Client = ReturnType<typeof client>;

/** Says what happened. Whether anybody is listened to is decided by Athena. */
function eventOf(update: Update, ask: Client): InboundEvent {
  const from = {
    // The id that stays the same, never a name a person can choose.
    userId: update.from.id,
    chatId: update.chat.id,
  };
  if (update.type === "press")
    return {
      kind: "press",
      ...from,
      ref: update.message,
      data: update.data,
      // Example Chat wants no answer to a press.
      ack: async () => {},
    };
  return {
    kind: "message",
    ...from,
    direct: update.chat.direct,
    username: update.from.username,
    text: update.text,
    files: (update.files ?? []).map(({ id, name, type, size, voice }) => ({
      name,
      mediaType: type,
      size,
      voice,
      download: async (signal = new AbortController().signal) => {
        const file = await ask(`/files/${encodeURIComponent(id)}`, { signal });
        return new Uint8Array(await file.arrayBuffer());
      },
    })),
  };
}

function exampleDriver(log: AthenaPluginApi["log"]): ImChannelDriver {
  return {
    async inspect({ secrets, apiBase, signal }) {
      try {
        const answer = await client(secrets.token!, apiBase)("/me", { signal });
        const me = (await answer.json()) as Record<string, string>;
        return {
          platformBotId: me.id!,
          username: me.username,
          displayName: me.name!,
        };
      } catch (error) {
        throw new ChannelCheckError(
          error instanceof ExampleError && error.status === 401
            ? "token_rejected"
            : "platform_unreachable",
        );
      }
    },

    create(context) {
      const ask = client(context.secrets.token!, context.apiBase);
      const stopped = new AbortController();
      let running: Promise<void> | undefined;
      return {
        runtime: {
          id: context.bot.id,
          start() {
            running ??= listen(context, ask, stopped.signal, log);
          },
          async stop() {
            stopped.abort();
            await running;
          },
        },
        chatFor: (chatId, pairing) =>
          exampleChat(context.bot.id, chatId, ask, chatSignal(stopped.signal, pairing)),
      };
    },
  };
}

/** Asks for what is new until the bot is stopped. */
async function listen(
  { bot, handle, saveCursor, report }: ChannelContext,
  ask: Client,
  signal: AbortSignal,
  log: AthenaPluginApi["log"],
): Promise<void> {
  const status = new StatusWriter({}, ({ status, lastError }) =>
    report({ status, problem: lastError }),
  );
  let cursor = bot.cursor ?? "0";
  let failures = 0;
  await status.set("connecting");
  while (!signal.aborted) {
    try {
      const answer = await ask(`/updates?after=${cursor}&wait=25`, { signal });
      const { updates } = (await answer.json()) as { updates: Update[] };
      failures = 0;
      await status.set("running");
      for (const update of updates) {
        if (signal.aborted) return;
        try {
          await handle(eventOf(update, ask));
        } catch (error) {
          // One message that fails does not stop the others. An error's
          // message may repeat what somebody wrote, so only its name is kept.
          log.warn("a message was not handled", {
            error: error instanceof Error ? error.name : typeof error,
          });
        }
        // Nothing is read twice, also when the next one is never reached.
        cursor = String(update.id);
        await saveCursor(cursor);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ExampleError && error.status === 401)
        // A code of the manifest's `problems`. Trying again would not help.
        return status.set("failed", "example-401");
      failures += 1;
      await status.set("connecting");
      await sleep(backoff(failures), signal);
    }
  }
}

/** The texts are Markdown, which Example Chat shows as it is. */
function exampleChat(botId: string, chatId: string, ask: Client, signal: AbortSignal): BotChat {
  const chat = `/chats/${encodeURIComponent(chatId)}`;
  const post = async (path: string, body: unknown): Promise<string> => {
    const answer = await ask(chat + path, { method: "POST", body, signal });
    return ((await answer.json()) as { id: string }).id;
  };
  const change = async (ref: unknown, body: unknown) => {
    await ask(`/messages/${encodeURIComponent(String(ref))}`, {
      method: "PATCH",
      body,
      signal,
    });
  };
  const cut = (text: string) => clipMarkdown(text, TEXT_LIMIT);
  return {
    key: `${botId}:${chatId}`,
    botId,
    textLimit: TEXT_LIMIT,
    send: (text) => post("/messages", { text: cut(text) }),
    edit: (ref, text) => change(ref, { text: cut(text) }),
    typing: async () => void (await post("/typing", {})),
    sendButtons: (text, buttons) => post("/messages", { text: cut(text), buttons }),
    closeButtons: (ref, text) => change(ref, { text: cut(text), buttons: [] }),
    sendFile({ filename, mediaType, bytes }) {
      const form = new FormData();
      form.set("file", blobOf(bytes, mediaType), filename);
      return post("/files", form);
    },
  };
}
