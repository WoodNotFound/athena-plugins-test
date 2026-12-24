/**
 * A Gateway dispatch as the bot core reads it (`../channel.ts`). Who is heard
 * is the core's call; this only says what the dispatch is.
 *
 * - A message with no `guild_id` is a DM: a bot cannot be in a group DM, so it
 *   is one-to-one. It counts as `direct` only when a person wrote it.
 * - The bot's own messages come back over the Gateway and are dropped here.
 * - A voice message is an `audio/ogg` attachment on a message flagged
 *   IS_VOICE_MESSAGE, so it is transcribed rather than shown as a file.
 * - A button press is a message-component interaction; it was already
 *   answered (deferred) when it arrived, see `discord-bot.ts`.
 */
import type { InboundEvent, InboundFile } from "@phi-ai/athena-plugin-sdk/im-channel";
import type {
  DiscordApi,
  DiscordAttachment,
  DiscordInteraction,
  DiscordMessage,
} from "./discord-api";

/** Message flag IS_VOICE_MESSAGE. */
export const VOICE_MESSAGE_FLAG = 1 << 13;
/** Message types a person writes: DEFAULT and REPLY; the rest are system notices. */
const USER_MESSAGE_TYPES = new Set([0, 19]);
/** Interaction type MESSAGE_COMPONENT. */
export const MESSAGE_COMPONENT = 3;

function fileOf(
  api: DiscordApi,
  attachment: DiscordAttachment,
  voiceMessage: boolean,
): InboundFile {
  const mediaType = attachment.content_type || "application/octet-stream";
  const voice = voiceMessage && mediaType.toLowerCase().startsWith("audio/");
  return {
    name: attachment.filename || `file-${attachment.id}`,
    mediaType,
    ...(attachment.size !== undefined ? { size: attachment.size } : {}),
    ...(voice ? { voice: true } : {}),
    download: (signal) => api.downloadAttachment(attachment.url, signal),
  };
}

export function readDiscordMessage(
  message: DiscordMessage,
  api: DiscordApi,
  botUserId: string | undefined,
): InboundEvent | undefined {
  const author = message.author;
  if (!author || author.id === botUserId) return undefined;
  if (message.type !== undefined && !USER_MESSAGE_TYPES.has(message.type)) {
    return undefined;
  }
  const voiceMessage = ((message.flags ?? 0) & VOICE_MESSAGE_FLAG) !== 0;
  return {
    kind: "message",
    direct: !message.guild_id && author.bot !== true,
    userId: author.id,
    chatId: message.channel_id,
    ...(author.username ? { username: author.username } : {}),
    text: (message.content ?? "").trim(),
    files: (message.attachments ?? []).map((attachment) => fileOf(api, attachment, voiceMessage)),
  };
}

/**
 * A button press. `ack` is the runtime's: the press was deferred on arrival,
 * and `ack` only answers again when that failed.
 */
export function readDiscordInteraction(
  interaction: DiscordInteraction,
  ack: (notice?: string) => Promise<void>,
): InboundEvent | undefined {
  if (interaction.type !== MESSAGE_COMPONENT) return undefined;
  const user = interaction.user ?? interaction.member?.user;
  const chatId = interaction.channel_id ?? interaction.channel?.id;
  const ref = interaction.message?.id;
  if (!user || !chatId || !ref) return undefined;
  return {
    kind: "press",
    userId: user.id,
    chatId,
    ref,
    data: interaction.data?.custom_id ?? "",
    ack,
  };
}
