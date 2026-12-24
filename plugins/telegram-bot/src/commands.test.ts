import assert from "node:assert/strict";
import { test } from "node:test";

import { telegramCommandMenus } from "./commands";

test("the command menu is set once in English and once for Chinese clients", () => {
  assert.deepEqual(telegramCommandMenus(), [
    {
      commands: [
        { command: "stop", description: "Stop what this chat started" },
        { command: "help", description: "How this bot works" },
      ],
    },
    {
      languageCode: "zh",
      commands: [
        { command: "stop", description: "停下这个对话里开始的事" },
        { command: "help", description: "这个机器人怎么用" },
      ],
    },
  ]);
});
