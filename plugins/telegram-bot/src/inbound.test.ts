import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readTelegramUpdate } from "./inbound";
import type { TelegramApi, TelegramUpdate } from "./telegram-api";

function fakeApi() {
  const calls: string[] = [];
  const api = {
    async getFile(fileId: string) {
      calls.push(`getFile:${fileId}`);
      return { file_path: `photos/${fileId}.bin` };
    },
    async downloadFile(path: string) {
      calls.push(`download:${path}`);
      return new TextEncoder().encode(`bytes of ${path}`);
    },
    async answerCallbackQuery(params: { callbackQueryId: string; text?: string }) {
      calls.push(`answer:${params.callbackQueryId}:${params.text ?? ""}`);
      return true;
    },
  } as unknown as TelegramApi;
  return { api, calls };
}

function message(
  fields: Record<string, unknown>,
  options: {
    from?: number;
    chat?: number;
    type?: string;
    isBot?: boolean;
  } = {},
): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 7,
      date: 0,
      chat: {
        id: options.chat ?? options.from ?? 42,
        type: (options.type ?? "private") as "private",
      },
      from: {
        id: options.from ?? 42,
        is_bot: options.isBot ?? false,
        username: "me",
      },
      ...fields,
    },
  } as TelegramUpdate;
}

describe("readTelegramUpdate", () => {
  it("reads a private text message as a direct message", () => {
    const { api } = fakeApi();
    assert.deepEqual(readTelegramUpdate(message({ text: " hi " }), api), {
      kind: "message",
      direct: true,
      userId: "42",
      chatId: "42",
      username: "me",
      text: "hi",
      files: [],
    });
  });

  it("is not direct in a group, from a bot, or in a chat that is not the sender's", () => {
    const { api } = fakeApi();
    const group = readTelegramUpdate(message({ text: "hi" }, { type: "group", chat: -5 }), api);
    const bot = readTelegramUpdate(message({ text: "hi" }, { isBot: true }), api);
    const other = readTelegramUpdate(message({ text: "hi" }, { chat: 43 }), api);
    for (const event of [group, bot, other]) {
      assert.equal(event?.kind, "message");
      assert.equal((event as { direct: boolean }).direct, false);
    }
  });

  it("takes the largest photo, a document and a voice note, with captions as text", async () => {
    const { api, calls } = fakeApi();
    const event = readTelegramUpdate(
      message({
        caption: "what is this?",
        photo: [
          { file_id: "small", width: 90, height: 90 },
          { file_id: "large", width: 1280, height: 1280, file_size: 1000 },
        ],
        document: {
          file_id: "doc",
          file_name: "report.pdf",
          mime_type: "application/pdf",
        },
        voice: { file_id: "v1", mime_type: "audio/ogg", file_size: 2000 },
      }),
      api,
    );
    assert.equal(event?.kind, "message");
    const files = (event as unknown as { files: Array<Record<string, unknown>> }).files;
    assert.equal((event as { text: string }).text, "what is this?");
    assert.deepEqual(
      files.map((f) => [f.name, f.mediaType, f.size, f.voice ?? false]),
      [
        ["photo-7.jpg", "image/jpeg", 1000, false],
        ["report.pdf", "application/pdf", undefined, false],
        ["voice-7.ogg", "audio/ogg", 2000, true],
      ],
    );
    const bytes = await (files[0] as { download(): Promise<Uint8Array> }).download();
    assert.equal(new TextDecoder().decode(bytes), "bytes of photos/large.bin");
    assert.deepEqual(calls, ["getFile:large", "download:photos/large.bin"]);
  });

  it("reads a button press and acknowledges it with a notice", async () => {
    const { api, calls } = fakeApi();
    const event = readTelegramUpdate(
      {
        update_id: 2,
        callback_query: {
          id: "q1",
          from: { id: 42, is_bot: false },
          data: "c:abc:0",
          message: {
            message_id: 9,
            date: 0,
            chat: { id: 42, type: "private" },
          },
        },
      },
      api,
    );
    assert.equal(event?.kind, "press");
    const press = event as {
      userId: string;
      chatId: string;
      ref: unknown;
      data: string;
      ack(n?: string): Promise<void>;
    };
    assert.deepEqual(
      [press.userId, press.chatId, press.ref, press.data],
      ["42", "42", 9, "c:abc:0"],
    );
    await press.ack("Chosen: Allow once");
    assert.deepEqual(calls, ["answer:q1:Chosen: Allow once"]);
  });

  it("ignores an update with neither a message nor a press", () => {
    const { api } = fakeApi();
    assert.equal(readTelegramUpdate({ update_id: 3 }, api), undefined);
  });
});
