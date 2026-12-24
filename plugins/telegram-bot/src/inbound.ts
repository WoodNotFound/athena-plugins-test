/**
 * A Telegram update as the bot core reads it (`../channel.ts`). Who is heard
 * is the core's call; this only says what the update is: a one-to-one chat
 * is a `private` chat whose id is the sender's (never a bot), and every
 * picture, file, voice note or clip comes with a way to download it.
 */
import type { InboundEvent, InboundFile } from "@phi-ai/athena-plugin-sdk/im-channel";
import type { TelegramApi, TelegramFileRef, TelegramMessage, TelegramUpdate } from "./telegram-api";

/** Telegram does not say a photo's type: it is always a JPEG. */
const PHOTO_TYPE = "image/jpeg";

function download(api: TelegramApi, ref: TelegramFileRef) {
  return async (signal?: AbortSignal): Promise<Uint8Array> => {
    const file = await api.getFile(ref.file_id, signal);
    if (!file.file_path) throw new Error("telegram-file-unavailable");
    return api.downloadFile(file.file_path, signal);
  };
}

function fileOf(
  api: TelegramApi,
  ref: TelegramFileRef,
  fallback: { name: string; mediaType: string; voice?: boolean },
): InboundFile {
  return {
    name: ref.file_name || fallback.name,
    mediaType: ref.mime_type || fallback.mediaType,
    ...(ref.file_size !== undefined ? { size: ref.file_size } : {}),
    ...(fallback.voice ? { voice: true } : {}),
    download: download(api, ref),
  };
}

/** The files one message carries. */
export function telegramFiles(api: TelegramApi, message: TelegramMessage): InboundFile[] {
  const files: InboundFile[] = [];
  const photo = message.photo?.at(-1); // the largest size
  if (photo) {
    files.push(
      fileOf(api, photo, {
        name: `photo-${message.message_id}.jpg`,
        mediaType: PHOTO_TYPE,
      }),
    );
  }
  if (message.document) {
    files.push(
      fileOf(api, message.document, {
        name: `file-${message.message_id}`,
        mediaType: "application/octet-stream",
      }),
    );
  }
  if (message.voice) {
    files.push(
      fileOf(api, message.voice, {
        name: `voice-${message.message_id}.ogg`,
        mediaType: "audio/ogg",
        voice: true,
      }),
    );
  }
  if (message.audio) {
    files.push(
      fileOf(api, message.audio, {
        name: `audio-${message.message_id}.mp3`,
        mediaType: "audio/mpeg",
      }),
    );
  }
  for (const video of [message.video, message.video_note, message.animation]) {
    if (video) {
      files.push(
        fileOf(api, video, {
          name: `video-${message.message_id}.mp4`,
          mediaType: "video/mp4",
        }),
      );
    }
  }
  return files;
}

export function readTelegramUpdate(
  update: TelegramUpdate,
  api: TelegramApi,
): InboundEvent | undefined {
  const press = update.callback_query;
  if (press) {
    const message = press.message;
    if (!message) return undefined;
    return {
      kind: "press",
      userId: String(press.from.id),
      chatId: String(message.chat.id),
      ref: message.message_id,
      data: press.data ?? "",
      ack: async (notice) => {
        await api.answerCallbackQuery({
          callbackQueryId: press.id,
          ...(notice ? { text: notice } : {}),
        });
      },
    };
  }
  const message = update.message;
  if (!message?.from) return undefined;
  return {
    kind: "message",
    direct:
      message.chat.type === "private" &&
      !message.from.is_bot &&
      message.chat.id === message.from.id,
    userId: String(message.from.id),
    chatId: String(message.chat.id),
    ...(message.from.username ? { username: message.from.username } : {}),
    text: (message.text ?? message.caption ?? "").trim(),
    files: telegramFiles(api, message),
  };
}
