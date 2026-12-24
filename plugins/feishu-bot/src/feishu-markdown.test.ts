import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildCard } from "./cards";
import { feishuMarkdown } from "./feishu-markdown";

describe("feishuMarkdown", () => {
  it("sends what the card renders as written", () => {
    const text = "# Plan\n\n**b** *i* ~~s~~ `c` [l](https://a.b)\n\n- one\n\n1. x\n\n> q";
    assert.equal(feishuMarkdown(text), text);
  });

  it("neutralises Feishu's own tags and any HTML outside code", () => {
    assert.equal(
      feishuMarkdown("Hi <at id=all></at>, <font color='red'>x</font> a<b"),
      "Hi &lt;at id=all>&lt;/at>, &lt;font color='red'>x&lt;/font> a&lt;b",
    );
    assert.equal(feishuMarkdown("- <at id=all></at>"), "- &lt;at id=all>&lt;/at>");
  });

  it("leaves code as written", () => {
    assert.equal(feishuMarkdown("use `<at>` here"), "use `<at>` here");
    assert.equal(feishuMarkdown("```html\n<b>x</b>\n```"), "```html\n<b>x</b>\n```");
    assert.equal(
      feishuMarkdown("- step\n  ```\n  <a>\n  ```\n- <b>"),
      "- step\n  ```\n  <a>\n  ```\n- &lt;b>",
    );
  });

  it("writes a table as a line per row", () => {
    assert.equal(
      feishuMarkdown("| 名称 | 价格 |\n|---|---|\n| 茶 | <3> |"),
      "• **茶** — 价格: &lt;3>",
    );
  });

  it("leaves text cut off mid-stream as the card would show it", () => {
    assert.equal(feishuMarkdown("Here is **bold te"), "Here is **bold te");
    assert.equal(feishuMarkdown("```py\nprint(1)\n"), "```py\nprint(1)\n");
  });
});

describe("buildCard", () => {
  it("puts the text in a markdown element, and a space when there is none", () => {
    const card = JSON.parse(buildCard("**hi**"));
    assert.deepEqual(card.body.elements, [{ tag: "markdown", content: "**hi**" }]);
    assert.deepEqual(JSON.parse(buildCard("")).body.elements, [{ tag: "markdown", content: " " }]);
  });

  it("cuts a long text between blocks to fit, never inside a code block", () => {
    const code = "```\n" + "代码\n".repeat(3_000) + "```";
    const text = `${"段落".repeat(2_000)}\n\n${code}`;
    const content = buildCard(text);
    assert.ok(Buffer.byteLength(content) <= 28 * 1024);
    const shown = String(JSON.parse(content).body.elements[0].content);
    assert.ok(shown.endsWith("…"));
    // Every fence that opens is closed.
    assert.equal((shown.match(/```/g) ?? []).length % 2, 0);
  });
});
