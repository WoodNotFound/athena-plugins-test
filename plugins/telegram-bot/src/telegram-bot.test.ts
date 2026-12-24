import assert from "node:assert/strict";
import test from "node:test";
import { telegramDriver } from "./telegram-bot";
import { TOKEN } from "./test-support";

test("stopped between two messages, it says where to go on after the first", async () => {
  const update = (update_id: number) => ({
    update_id,
    message: {
      message_id: update_id,
      date: 0,
      chat: { id: 42, type: "private" },
      from: { id: 42, is_bot: false },
      text: `message ${update_id}`,
    },
  });
  const driver = telegramDriver({
    fetch: async (input) =>
      Response.json({
        ok: true,
        result: String(input).endsWith("/getUpdates") ? [update(7), update(8)] : true,
      }),
  });
  const heard: string[] = [];
  const cursors: string[] = [];
  let stopping: Promise<void> | undefined;
  const { runtime } = driver.create({
    bot: { id: "b", displayName: "B", platformBotId: "1", cursor: "7" },
    secrets: { token: TOKEN },
    async handle(event) {
      if (event.kind === "message") heard.push(event.text);
      stopping ??= runtime.stop();
    },
    saveCursor: async (cursor) => void cursors.push(cursor),
    report: async () => {},
  });
  runtime.start();
  while (!stopping) await new Promise((resolve) => setTimeout(resolve, 1));
  await stopping;
  assert.deepEqual(heard, ["message 7"]);
  assert.deepEqual(cursors, ["8"]);
});
