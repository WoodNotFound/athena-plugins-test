/**
 * A Slack Socket Mode payload as the bot core reads it (`../channel.ts`).
 * Who is heard is the core's call; this only says what the payload is.
 *
 * Ported in part from dsh-im's `normalizeSlackEvent` in
 * `src/channels/slack/slack-runtime.mjs` (MIT, xmanrui/dsh-im at 0694642).
 *
 * - A message is direct when it is in an `im` channel (a DM with the bot)
 *   and comes from a person: never another bot, an app, or the bot itself.
 * - Only a new message counts. Edits, deletions, joins and every other
 *   `subtype` are dropped, except `file_share` (a message with files).
 * - Slack writes `&`, `<` and `>` as entities and wraps mentions and links in
 *   `<…>`; the text is turned back into what the person typed.
 * - A press counts only on a button this bot drew (`BUTTON_ACTION_PREFIX`).
 */
import type {
  InboundEvent,
  InboundFile,
  MessageContext,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import type {
  SlackApi,
  SlackEventPayload,
  SlackFile,
  SlackInteractivePayload,
  SlackThreadMessage,
} from "./slack-api";

/** Every button the bot sends has an `action_id` with this prefix. */
export const BUTTON_ACTION_PREFIX = "athena-";

/** A message's text as typed: mentions, channels and links unwrapped, entities decoded. */
export function slackText(value: string | undefined): string {
  if (!value) return "";
  return value
    .replace(/<([^<>]*)>/g, (_whole, inner: string) => {
      const [target = "", label] = inner.split("|", 2);
      if (target.startsWith("@")) return label ? `@${label}` : target;
      if (target.startsWith("#")) return `#${label || target.slice(1)}`;
      if (target.startsWith("!")) {
        // `<!here>`, `<!channel>`, `<!subteam^ID|@team>`, `<!date^…|fallback>`.
        return label || `@${target.slice(1).split("^", 1)[0]}`;
      }
      const url = target.replace(/^mailto:/, "");
      return label && label !== url ? `${label} (${target})` : url;
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Text as Slack shows it literally: its three control characters escaped. */
export function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * A clip recorded in Slack (the microphone button), which Athena
 * transcribes; an uploaded audio file stays a file.
 */
function isVoiceClip(file: SlackFile): boolean {
  return file.subtype === "slack_audio" || file.audio_wave_samples !== undefined;
}

function nameOf(file: SlackFile, fallback: string): string {
  return file.name || file.title || fallback;
}

function fileOf(api: SlackApi, file: SlackFile, index: number): InboundFile | undefined {
  const url = file.url_private_download || file.url_private;
  const lookup = !url && file.file_access === "check_file_info" && file.id;
  if (!url && !lookup) return undefined;
  const voice = isVoiceClip(file);
  let mediaType = (file.mimetype || "application/octet-stream").toLowerCase();
  // A recorded clip is audio in a WebM or MP4 box, whatever Slack labels it.
  if (voice && mediaType.startsWith("video/")) {
    mediaType = mediaType.replace(/^video\//, "audio/");
  }
  return {
    name: nameOf(file, voice ? `voice-${index + 1}.webm` : `file-${index + 1}`),
    mediaType,
    ...(Number.isSafeInteger(file.size) && (file.size ?? -1) >= 0 ? { size: file.size } : {}),
    ...(voice ? { voice: true } : {}),
    ...(file.id ? { key: file.id } : {}),
    download: async (signal?: AbortSignal) => {
      if (url) return api.downloadFile(url, signal);
      const info = await api.fileInfo(file.id as string, signal);
      const resolved = info.url_private_download || info.url_private;
      if (!resolved) throw new Error("slack-file-unavailable");
      return api.downloadFile(resolved, signal);
    },
  };
}

/** The files one message carries, each downloaded on demand with the bot token. */
export function slackFiles(api: SlackApi, files: SlackFile[] | undefined): InboundFile[] {
  if (!Array.isArray(files)) return [];
  return files
    .map((file, index) => fileOf(api, file, index))
    .filter((file): file is InboundFile => file !== undefined);
}

/** An `events_api` payload as an event, or undefined when it is nothing to hear. */
export function readSlackEvent(
  payload: SlackEventPayload,
  api: SlackApi,
  botUserId: string,
): InboundEvent | undefined {
  const event = payload.event;
  if (payload.type !== "event_callback") return undefined;
  // Slack's agent stop button: the session in `thread_ts` is to stop.
  if (event?.type === "agent_session_stopped") {
    if (!event.channel || !event.user) return undefined;
    return {
      kind: "stop",
      userId: event.user,
      chatId: event.channel,
      ...(event.thread_ts ? { thread: event.thread_ts } : {}),
    };
  }
  if (event?.type !== "message") return undefined;
  if (event.subtype && event.subtype !== "file_share") return undefined;
  if (!event.channel || !event.user || event.bot_id || event.app_id) {
    return undefined;
  }
  if (event.user === botUserId) return undefined;
  const username = event.user_profile?.name || event.user_profile?.display_name;
  const channel = event.channel;
  const thread = event.thread_ts;
  const ts = event.ts;
  return {
    kind: "message",
    direct: event.channel_type === "im",
    userId: event.user,
    chatId: event.channel,
    ...(username ? { username } : {}),
    text: slackText(event.text).trim(),
    files: slackFiles(api, event.files),
    // An agent runs one session per thread: a new message starts its own,
    // a reply in a thread continues that one.
    ...(event.thread_ts || event.ts ? { thread: event.thread_ts ?? event.ts } : {}),
    // A reply in a thread answers that thread: Athena reads it with it.
    ...(thread && ts && thread !== ts
      ? {
          context: (signal?: AbortSignal) =>
            slackThreadContext(api, {
              channel,
              thread,
              before: ts,
              botUserId,
              ...(signal ? { signal } : {}),
            }),
        }
      : {}),
  };
}

/**
 * A `block_actions` payload as a press. The envelope is acked on arrival, so
 * `ack` only shows the notice, as a line only the presser sees.
 */
export function readSlackAction(
  payload: SlackInteractivePayload,
  api: SlackApi,
): InboundEvent | undefined {
  if (payload.type !== "block_actions") return undefined;
  const action = payload.actions?.find(
    (entry) => entry.type === "button" && entry.action_id?.startsWith(BUTTON_ACTION_PREFIX),
  );
  const userId = payload.user?.id;
  const chatId = payload.channel?.id ?? payload.container?.channel_id;
  const ref = payload.message?.ts ?? payload.container?.message_ts;
  if (!action || !userId || !chatId || !ref) return undefined;
  return {
    kind: "press",
    userId,
    chatId,
    ref,
    data: action.value ?? "",
    ack: async (notice) => {
      if (!notice) return;
      await api.postEphemeral({
        channel: chatId,
        user: userId,
        text: escapeSlack(notice),
      });
    },
  };
}

/*
 * The thread a reply was sent in, as the context Athena reads with the
 * reply (`InboundEvent.context`). Every message the owner sends reaches the
 * one desk conversation; Slack's thread only says where the answer goes, so
 * without it a reply such as "?" in an older thread reads as a reply to
 * whatever Athena said last. A reply in a thread carries what was said in
 * that thread before it, oldest first, files included: the thread's first
 * message, then the latest `THREAD_CONTEXT_LATEST` before the reply. Each
 * message's words are cut at `THREAD_CONTEXT_CHARS`, and the oldest of the
 * latest ones give way while their words come to more than
 * `THREAD_CONTEXT_TOTAL_CHARS`. The thread is read page by page up to the
 * reply, at most `THREAD_CONTEXT_PAGES` pages.
 */

export const THREAD_CONTEXT_LATEST = 100;
export const THREAD_CONTEXT_CHARS = 2000;
export const THREAD_CONTEXT_TOTAL_CHARS = 60_000;
export const THREAD_CONTEXT_PAGES = 25;

export const THREAD_CONTEXT_INTRO =
  "The user sent this message as a reply in a Slack thread, so it answers what was said in that thread. The thread before it, oldest first:";

/** Slack's `ts` ("1732250000.000100") as an order: seconds, then the rest. */
function compareTs(a: string, b: string): number {
  const [aSec = "0", aSub = "0"] = a.split(".");
  const [bSec = "0", bSub = "0"] = b.split(".");
  return Number(aSec) - Number(bSec) || Number(aSub) - Number(bSub);
}

/** The words a block shows, for a message drawn with blocks and no `text`. */
function blockText(value: unknown, depth = 0): string[] {
  if (depth > 6 || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((entry) => blockText(entry, depth + 1));
  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") return [record.text];
  return [
    ...blockText(record.text, depth + 1),
    ...blockText(record.elements, depth + 1),
    ...blockText(record.fields, depth + 1),
  ];
}

function textOf(message: SlackThreadMessage): string {
  const text =
    slackText(message.text).trim() || slackText(blockText(message.blocks).join("")).trim();
  return text.length > THREAD_CONTEXT_CHARS ? `${text.slice(0, THREAD_CONTEXT_CHARS)}…` : text;
}

/**
 * What was said in `thread` before the message `before`; undefined when
 * nothing was.
 */
export async function slackThreadContext(
  api: SlackApi,
  params: {
    channel: string;
    thread: string;
    before: string;
    botUserId: string;
    signal?: AbortSignal;
  },
): Promise<MessageContext | undefined> {
  type Said = MessageContext["messages"][number];
  let first: Said | undefined;
  let latest: Said[] = [];
  let left = 0;
  let cursor: string | undefined;
  for (let page = 0; page < THREAD_CONTEXT_PAGES; page++) {
    const read = await api.replies({
      channel: params.channel,
      ts: params.thread,
      ...(cursor ? { cursor } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    let reached = false;
    for (const message of read.messages) {
      if (typeof message.ts !== "string") continue;
      if (compareTs(message.ts, params.before) >= 0) {
        reached = true;
        continue;
      }
      const said: Said = {
        fromBot: !!message.bot_id || message.user === params.botUserId,
        text: textOf(message),
        files: slackFiles(api, message.files),
      };
      if (!said.text && said.files.length === 0) continue;
      if (!first) first = said;
      else latest.push(said);
    }
    if (latest.length > THREAD_CONTEXT_LATEST) {
      left += latest.length - THREAD_CONTEXT_LATEST;
      latest = latest.slice(-THREAD_CONTEXT_LATEST);
    }
    cursor = read.nextCursor;
    if (reached || !cursor) break;
  }
  if (!first) return undefined;
  let length = latest.reduce((n, said) => n + said.text.length, 0);
  while (latest.length > 0 && length > THREAD_CONTEXT_TOTAL_CHARS) {
    length -= latest[0]!.text.length;
    latest = latest.slice(1);
    left += 1;
  }
  return { intro: THREAD_CONTEXT_INTRO, messages: [first, ...latest], left };
}
