import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { discordLength, discordMarkdown } from "./discord-markdown";

describe("discordMarkdown", () => {
  it("sends what Discord renders as written", () => {
    const text =
      "# Plan\n\n**b** *i* ~~s~~ `c` [l](https://a.b)\n\n- one\n  - two\n\n1. x\n\n> q\n\n```js\nlet a = 1 < 2;\n```\n";
    assert.equal(discordMarkdown(text), text);
  });

  it("writes a table as a line per row", () => {
    assert.equal(
      discordMarkdown(
        "Prices:\n\n| Item | Price |\n|---|---|\n| Tea | 3 |\n| Cake | **5** |\n\nDone.",
      ),
      "Prices:\n\n• **Tea** — Price: 3\n• **Cake** — Price: **5**\n\nDone.",
    );
  });

  it("brings headings below ### up to ###", () => {
    assert.equal(discordMarkdown("#### Deep\n\n###### Deeper"), "### Deep\n\n### Deeper");
  });

  it("leaves text cut off mid-stream as Discord would show it", () => {
    assert.equal(discordMarkdown("Here is **bold te"), "Here is **bold te");
    assert.equal(discordMarkdown("```py\nprint(1)\n"), "```py\nprint(1)\n");
    assert.equal(discordMarkdown("| A | B |\n|---|---|"), "**A · B**");
  });

  it("measures a message by the text Discord gets", () => {
    assert.equal(discordLength("| A | B |\n|---|---|\n| x | y |"), "• **x** — B: y".length);
  });
});
