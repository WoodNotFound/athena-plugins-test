/**
 * What a plugin for an IM channel (Telegram, Slack, Discord, Feishu) implements,
 * and what it gets. It knows its platform's wire and nothing else: it turns
 * platform updates into `InboundEvent`s and offers a chat as a `BotChat`. Who
 * may talk to the bot, pairing, the conversation and what happens to files are
 * decided by Athena, once for every channel.
 */

export type ImBotStatus = "stopped" | "connecting" | "running" | "failed";

/** One bot a person connected, as its plugin sees it. */
export interface ImBotInfo {
  id: string;
  displayName: string;
  /** The platform's id and handle for the bot itself. */
  platformBotId: string;
  platformUsername?: string;
  /** Settings that are not secret. */
  settings?: Record<string, string>;
  /** Where to go on reading, as `saveCursor` last stored it. */
  cursor?: string;
}

/** A file the person sent, downloaded only when Athena needs it. */
export interface InboundFile {
  name: string;
  mediaType: string;
  /** Bytes, when the platform says; checked again after the download. */
  size?: number;
  /** A voice note recorded in the app (transcribed, never shown as a file). */
  voice?: boolean;
  /**
   * The platform's own id for the file, the same each time it is read (a
   * Slack file id), so a file is stored once however often it is read.
   */
  key?: string;
  download(signal?: AbortSignal): Promise<Uint8Array>;
}

/**
 * What surrounds a message on its platform and Athena should read with it: the
 * Slack thread a reply was sent in. Athena reads it as a note about the message,
 * never as the person's own words.
 */
export interface MessageContext {
  /** What the context is, said first. */
  intro: string;
  /** What was said there before the message, oldest first. */
  messages: Array<{ fromBot: boolean; text: string; files: InboundFile[] }>;
  /** How many messages were left out after the first (a long thread). */
  left: number;
}

/** A file Athena made, as a chat sends it. */
export interface OutboundFile {
  filename: string;
  mediaType: string;
  bytes: Uint8Array;
}

/**
 * A reply the platform streams itself (Slack's agent streams), in place of
 * editing a message. It falls back to plain messages on its own when the
 * platform refuses, so the caller never needs a second path.
 */
export interface NativeReplyStream {
  append(delta: string): void;
  /** Show the final text (when longer than what streamed) and end the stream. */
  finish(finalText?: string): Promise<void>;
  /**
   * End the stream with what it already showed, sending nothing more: the
   * chat is no longer the bot's paired one.
   */
  cancel(): void;
}

/**
 * How a send learns the chat may no longer get it: `proceed` is asked right
 * before each platform call that shows something (a file's publication after
 * its upload, each part of a stream), and false means send nothing more (the
 * bot was unpaired, or paired with someone else, meanwhile).
 */
export interface SendOptions {
  proceed?: () => boolean;
}

/**
 * One IM chat a bot talks in. `key` is unique per bot and chat.
 *
 * Every text a chat is handed is Markdown; the chat renders it the way its
 * platform shows formatting (`im-helpers` parses and cuts it). The bots' own
 * words are written to read the same either way.
 */
export interface BotChat {
  readonly key: string;
  readonly botId: string;
  /**
   * The thread this chat answers in, where the platform runs one session per
   * thread (Slack agents). Shares `key` with its chat, so `/stop` in the chat
   * reaches it.
   */
  readonly thread?: string;
  /** The same chat, answering in `thread`. */
  inThread?(thread: string): BotChat;
  /** A platform-native stream for one run's reply, or undefined to edit messages. */
  openStream?(options?: SendOptions): NativeReplyStream | undefined;
  /** A turn is over: leave the platform's "working" state. */
  settle?(): Promise<void>;
  /** Characters one message may hold on this platform. */
  readonly textLimit: number;
  /**
   * How long the platform counts the message a Markdown text becomes, where
   * that differs from the text's own length (Telegram counts the text after
   * parsing). Replies are cut so each part measures within `textLimit`.
   */
  measure?(markdown: string): number;
  send(text: string): Promise<unknown>;
  edit(ref: unknown, text: string): Promise<void>;
  typing(): Promise<void>;
  sendButtons(text: string, buttons: Array<{ label: string; data: string }>): Promise<unknown>;
  /** Replace a card's text and take its buttons away. */
  closeButtons(ref: unknown, text: string): Promise<void>;
  /** An image as a picture where the platform shows one, any other file as a file. */
  sendFile(file: OutboundFile, options?: SendOptions): Promise<unknown>;
}

/**
 * What a platform update means, before anyone is trusted. `direct`: a
 * one-to-one chat between the sender and the bot (never a group or channel).
 */
export type InboundEvent =
  | {
      kind: "message";
      direct: boolean;
      userId: string;
      chatId: string;
      username?: string;
      text: string;
      files: InboundFile[];
      /** Where to answer, on platforms that thread a session (Slack agents). */
      thread?: string;
      /**
       * What the platform holds around the message that Athena should read
       * with it (the Slack thread a reply was sent in), read when Athena
       * takes the message; undefined when there is nothing to add.
       */
      context?: (signal?: AbortSignal) => Promise<MessageContext | undefined>;
    }
  | {
      /** The platform's own stop control (Slack's agent stop button). */
      kind: "stop";
      userId: string;
      chatId: string;
      thread?: string;
    }
  | {
      kind: "press";
      userId: string;
      chatId: string;
      /** The pressed message, as the chat's `closeButtons` takes it. */
      ref: unknown;
      data: string;
      /** Acknowledge the press on the platform, with a short notice. */
      ack(notice?: string): Promise<void>;
    };

/** A bot's connection to its platform. Who is heard is decided by Athena. */
export interface BotRuntime {
  readonly id: string;
  start(): void;
  stop(): Promise<void>;
}

/** What a bot's runtime is built with. */
export interface ChannelContext {
  bot: ImBotInfo;
  /** The bot's secrets, by the names the manifest declares. */
  secrets: Record<string, string>;
  /** Where the platform's API is, when not the public one (development). */
  apiBase?: string;
  /** Hand every inbound event here. */
  handle(event: InboundEvent): Promise<void>;
  saveCursor(cursor: string): Promise<void>;
  /**
   * All a plugin may write about its bot. `repeatedConflict`: the same conflict
   * was met again, which Athena notes without storing the status once more.
   */
  report(
    change: {
      status?: ImBotStatus;
      /** A code of the manifest's `problems`, or one Athena already knows; null clears it. */
      problem?: string | null;
      username?: string;
      /** Merged into the bot's own. */
      settings?: Record<string, string>;
    },
    repeatedConflict?: true,
  ): Promise<void>;
}

/** Who a bot is on its platform, read when the user adds it. */
export interface BotIdentity {
  platformBotId: string;
  username?: string;
  displayName: string;
  /** Settings learned while checking (not secret), stored on the bot. */
  settings?: Record<string, string>;
  /** Given settings used only while checking, never stored (Slack's contact email). */
  transientSettings?: readonly string[];
}

/**
 * Why a bot could not be added, as Athena's settings say it. A plugin has its
 * own copy of this class, so Athena knows it by name (`isErrorNamed`).
 */
export class ChannelCheckError extends Error {
  constructor(
    readonly code:
      | "invalid_token"
      | "token_rejected"
      | "platform_unreachable"
      | "contact_not_found",
  ) {
    super(code);
    this.name = "ChannelCheckError";
  }
}

export interface ImChannelDriver {
  /** Check the secrets with the platform and say who the bot is. */
  inspect(params: {
    secrets: Record<string, string>;
    settings: Record<string, string>;
    apiBase?: string;
    signal: AbortSignal;
  }): Promise<BotIdentity>;
  /** A runtime for one bot, with its chat factory. */
  create(context: ChannelContext): {
    runtime: BotRuntime;
    /**
     * A chat of this bot. With `pairing`, every call the chat makes (a send,
     * a retry's wait, a token fetch) also stops when that signal aborts, which
     * it does when the chat is unpaired or paired again.
     */
    chatFor(chatId: string, pairing?: AbortSignal): BotChat;
  };
  /** A link that opens the bot with the pairing code, where the platform has one. */
  pairingLink?(bot: ImBotInfo, code: string): string | undefined;
  /** A link that opens the bot's chat in the platform's own app. */
  appLink?(bot: ImBotInfo): string | undefined;
  /**
   * Send the pairing code to the person named when the bot was added, so the
   * bot is the one to start the conversation (Slack's contact email).
   * Resolves to whether a message went out.
   */
  greet?(params: {
    bot: ImBotInfo;
    secrets: Record<string, string>;
    apiBase?: string;
    code: string;
    language: string;
  }): Promise<boolean>;
  /** What the person pastes into the platform to create the app. */
  setup?(input: { name: string; color: string; language: string }): string;
}
