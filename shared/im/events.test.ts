import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboundEvent } from "@phi-ai/athena-plugin-sdk/im-channel";
import { handOver } from "./events";

const event: InboundEvent = {
  kind: "message",
  direct: true,
  userId: "7",
  chatId: "8",
  text: "my secret plan",
  files: [],
};

test("a message that was not handled is logged without a word of it", async () => {
  const lines: unknown[] = [];
  const log = {
    debug: () => {},
    warn: (message: string, details?: unknown) => void lines.push([message, details]),
  };
  const bot = { id: "bot-1" };
  await handOver({ bot, handle: async () => {} }, event, log);
  assert.deepEqual(lines, []);
  await handOver(
    {
      bot,
      handle: async ({ kind }) => {
        throw new TypeError(`cannot read "my secret plan" of a ${kind}`);
      },
    },
    event,
    log,
  );
  assert.deepEqual(lines, [["a message was not handled", { botId: "bot-1", error: "TypeError" }]]);
});
