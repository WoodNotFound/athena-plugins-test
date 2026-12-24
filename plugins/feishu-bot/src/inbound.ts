/**
 * A Feishu event as the bot core reads it (`../channel.ts`). Who is heard is
 * the core's call; this only says what the event is: a one-to-one chat is a
 * `p2p` chat whose sender is a person (`sender_type: user`), and every
 * picture, file, voice note or clip comes with a way to download it.
 *
 * Content shapes follow dsh-im's `message-utils.mjs` (MIT, xmanrui/dsh-im
 * at 0694642) and the SDK's `normalizeCardAction`.
 */
import type { InboundEvent, InboundFile } from "@phi-ai/athena-plugin-sdk/im-channel";
import type { FeishuApi } from "./feishu-api";

/** A schema 2.0 event as the long connection delivers it. */
export interface FeishuEnvelope {
  schema?: string;
  header?: { event_id?: string; event_type?: string; create_time?: string };
  event?: unknown;
  /** A card callback in the older shape carries its fields at the top. */
  open_message_id?: string;
  open_chat_id?: string;
  open_id?: string;
  action?: unknown;
}

interface FeishuMention {
  key?: string;
}

interface FeishuMessageEvent {
  sender?: {
    sender_id?: { open_id?: string };
    sender_type?: string;
  };
  message?: {
    message_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    mentions?: FeishuMention[];
  };
}

interface FeishuCardEvent {
  operator?: { open_id?: string };
  action?: { value?: unknown };
  context?: { open_message_id?: string; open_chat_id?: string };
  open_message_id?: string;
  open_chat_id?: string;
  open_id?: string;
}

/** Feishu does not say an image's type; message images are mostly JPEG or PNG. */
const IMAGE_TYPE = "image/jpeg";

const TYPES_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  zip: "application/zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
};

function typeOfName(name: string, fallback: string): string {
  const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  return (extension && TYPES_BY_EXTENSION[extension]) || fallback;
}

function parseContent(content: string | undefined): Record<string, unknown> {
  if (!content) return {};
  try {
    const value: unknown = JSON.parse(content);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** Mention placeholders (`@_user_1`) are the platform's, not the sender's words. */
function withoutMentions(text: string, mentions: FeishuMention[] | undefined): string {
  let out = text;
  for (const mention of mentions ?? []) {
    if (mention.key) out = out.split(mention.key).join("");
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * A rich-text (`post`) message as text and its pictures. Received posts are
 * `{ title, content }`; a locale wrapper (`{ zh_cn: { … } }`) is read too.
 */
export function flattenPost(parsed: Record<string, unknown>): {
  text: string;
  imageKeys: string[];
} {
  let post = parsed;
  if (!Array.isArray(post.content)) {
    const localized = Object.values(parsed).find(
      (value) =>
        value &&
        typeof value === "object" &&
        Array.isArray((value as { content?: unknown }).content),
    );
    if (localized) post = localized as Record<string, unknown>;
  }
  const lines: string[] = [];
  const title = stringOf(post.title)?.trim();
  if (title) lines.push(title);
  const imageKeys: string[] = [];
  for (const paragraph of Array.isArray(post.content) ? post.content : []) {
    if (!Array.isArray(paragraph)) continue;
    let line = "";
    for (const element of paragraph as Array<Record<string, unknown>>) {
      const tag = String(element?.tag ?? "").toLowerCase();
      if (tag === "img") {
        const key = stringOf(element.image_key);
        if (key) imageKeys.push(key);
      } else if (tag === "text" || tag === "a" || tag === "md" || tag === "code_block") {
        line += stringOf(element.text) ?? "";
      } else if (tag === "at") {
        const name = stringOf(element.user_name);
        if (name) line += `@${name}`;
      }
    }
    if (line.trim()) lines.push(line);
  }
  return { text: lines.join("\n"), imageKeys };
}

function resource(
  api: FeishuApi,
  messageId: string,
  key: string,
  type: "image" | "file",
  meta: { name: string; mediaType: string; voice?: boolean },
): InboundFile {
  return {
    name: meta.name,
    mediaType: meta.mediaType,
    ...(meta.voice ? { voice: true } : {}),
    download: (signal) =>
      api.downloadResource({
        messageId,
        key,
        type,
        ...(signal ? { signal } : {}),
      }),
  };
}

/** The text and files of one received message. */
export function feishuMessageContent(
  api: FeishuApi,
  message: NonNullable<FeishuMessageEvent["message"]>,
): { text: string; files: InboundFile[] } {
  const id = message.message_id ?? "";
  const parsed = parseContent(message.content);
  const files: InboundFile[] = [];
  let text = "";
  switch (message.message_type) {
    case "text":
      text = stringOf(parsed.text) ?? "";
      break;
    case "post": {
      const post = flattenPost(parsed);
      text = post.text;
      post.imageKeys.forEach((key, index) => {
        files.push(
          resource(api, id, key, "image", {
            name: `image-${id}-${index + 1}.jpg`,
            mediaType: IMAGE_TYPE,
          }),
        );
      });
      break;
    }
    case "image": {
      const key = stringOf(parsed.image_key);
      if (key) {
        files.push(
          resource(api, id, key, "image", {
            name: `image-${id}.jpg`,
            mediaType: IMAGE_TYPE,
          }),
        );
      }
      break;
    }
    case "file": {
      const key = stringOf(parsed.file_key);
      const name = stringOf(parsed.file_name) ?? `file-${id}`;
      if (key) {
        files.push(
          resource(api, id, key, "file", {
            name,
            mediaType: typeOfName(name, "application/octet-stream"),
          }),
        );
      }
      break;
    }
    case "audio": {
      // Voice notes recorded in the app are Opus in an Ogg container.
      const key = stringOf(parsed.file_key);
      if (key) {
        files.push(
          resource(api, id, key, "file", {
            name: `voice-${id}.ogg`,
            mediaType: "audio/ogg",
            voice: true,
          }),
        );
      }
      break;
    }
    case "media": {
      const key = stringOf(parsed.file_key);
      const name = stringOf(parsed.file_name) ?? `video-${id}.mp4`;
      if (key) {
        files.push(
          resource(api, id, key, "file", {
            name,
            mediaType: typeOfName(name, "video/mp4"),
          }),
        );
      }
      break;
    }
    default:
      break;
  }
  return { text: withoutMentions(text, message.mentions), files };
}

/**
 * The event's meaning, or undefined for one the bot does not read. `ack`
 * answers a card press on the long connection (with a toast for `notice`).
 */
export function readFeishuEvent(
  envelope: FeishuEnvelope,
  api: FeishuApi,
  ack: (notice?: string) => Promise<void>,
): InboundEvent | undefined {
  const type = envelope.header?.event_type;
  if (type === "im.message.receive_v1") {
    const event = (envelope.event ?? {}) as FeishuMessageEvent;
    const message = event.message;
    const userId = event.sender?.sender_id?.open_id;
    if (!message?.chat_id || !userId) return undefined;
    const { text, files } = feishuMessageContent(api, message);
    return {
      kind: "message",
      direct: message.chat_type === "p2p" && event.sender?.sender_type === "user",
      userId,
      chatId: message.chat_id,
      text,
      files,
    };
  }
  // A schema 2.0 `card.action.trigger`, or a callback in the older shape.
  const card = (
    type === "card.action.trigger"
      ? envelope.event
      : !type && envelope.action
        ? envelope
        : undefined
  ) as FeishuCardEvent | undefined;
  if (!card) return undefined;
  const ref = card.context?.open_message_id ?? card.open_message_id;
  const chatId = card.context?.open_chat_id ?? card.open_chat_id;
  const userId = card.operator?.open_id ?? card.open_id;
  if (!ref || !chatId || !userId) return undefined;
  const value = card.action?.value;
  const data =
    value && typeof value === "object"
      ? (value as { data?: unknown }).data
      : typeof value === "string"
        ? value
        : undefined;
  return {
    kind: "press",
    userId,
    chatId,
    ref,
    data: typeof data === "string" ? data : "",
    ack,
  };
}
