import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FetchLike } from "../../../shared/im/http";
import { TelegramApi } from "./telegram-api";
import { TelegramChat } from "./telegram-bot";
import { telegramHtml, telegramLength, telegramPlain } from "./telegram-html";

describe("telegramHtml", () => {
  it("makes headings bold lines", () => {
    assert.equal(
      telegramHtml("# Plan\n\n### Step *one*\ntext"),
      "<b>Plan</b>\n\n<b>Step <i>one</i></b>\n\ntext",
    );
  });

  it("makes list items bullet and number lines, nested ones indented", () => {
    assert.equal(
      telegramHtml("- a\n- **b**\n  - c\n    d\n\n3. x\n4. y"),
      "• a\n• <b>b</b>\n    ◦ c\n      d\n\n3. x\n4. y",
    );
  });

  it("shows task items as boxes", () => {
    assert.equal(telegramHtml("- [x] done\n- [ ] todo"), "☑ done\n☐ todo");
  });

  it("writes bold, italic, strike and inline code", () => {
    assert.equal(
      telegramHtml("**b** *i* _i_ ~~s~~ `a<b` ***bi***"),
      "<b>b</b> <i>i</i> <i>i</i> <s>s</s> <code>a&lt;b</code> <i><b>bi</b></i>",
    );
  });

  it("opens only safe links, with the address escaped", () => {
    assert.equal(
      telegramHtml('[site](https://a.b/?q="x"&y=1) [x](javascript:alert(1)) <https://c.d>'),
      '<a href="https://a.b/?q=&quot;x&quot;&amp;y=1">site</a> x <a href="https://c.d">https://c.d</a>',
    );
  });

  it("writes code blocks as pre, with the language when it is a plain word", () => {
    assert.equal(
      telegramHtml("```ts\nif (a < b && c > d) {}\n```"),
      '<pre><code class="language-ts">if (a &lt; b &amp;&amp; c &gt; d) {}</code></pre>',
    );
    assert.equal(telegramHtml("```\nraw\n```"), "<pre>raw</pre>");
    assert.equal(telegramHtml('```x"><b>\ncode\n```'), "<pre>code</pre>");
  });

  it("writes quotes, flattening a quote inside a quote", () => {
    assert.equal(telegramHtml("> one\n> > two"), "<blockquote>one\n\ntwo</blockquote>");
  });

  it("writes a table as a line per row", () => {
    assert.equal(
      telegramHtml("| Name | Price |\n|---|---|\n| **A** & co | 1 < 2 |"),
      "• <b><b>A</b> &amp; co</b> — Price: 1 &lt; 2",
    );
  });

  it("escapes &, < and > in text, and never passes the model's tags", () => {
    assert.equal(
      telegramHtml("a < b & c > d <b>not a tag</b> &amp;"),
      "a &lt; b &amp; c &gt; d &lt;b&gt;not a tag&lt;/b&gt; &amp;",
    );
  });

  it("gives valid HTML for text cut off mid-stream", () => {
    assert.equal(telegramHtml("Here is **bold te"), "Here is **bold te");
    assert.equal(
      telegramHtml("Run:\n\n```sh\nnpm i <pkg>"),
      'Run:\n\n<pre><code class="language-sh">npm i &lt;pkg&gt;</code></pre>',
    );
    assert.equal(telegramHtml("| A | B |\n|---|---|"), "<b>A · B</b>");
    // A half-written link: the address alone is linked, as GFM links a bare one.
    assert.equal(telegramHtml("[half](https://a"), '[half](<a href="https://a">https://a</a>');
    assert.equal(telegramHtml("- one\n- "), "• one\n•");
  });

  it("writes a rule as a line", () => {
    assert.equal(telegramHtml("a\n\n---\n\nb"), "a\n\n──────\n\nb");
  });
});

describe("telegramPlain", () => {
  it("drops formatting and keeps a link's address", () => {
    assert.equal(
      telegramPlain("# T\n\n**b** <x> [site](https://a.b) `c`\n\n> q"),
      "T\n\nb <x> site (https://a.b) c\n\n> q",
    );
    assert.equal(telegramLength("**bold**"), 4);
  });
});

/** A Telegram API that refuses HTML once, as when it cannot parse entities. */
function telegram(refuseHtml: boolean) {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  let refused = false;
  const fetch: FetchLike = async (input, init) => {
    const method = String(input).split("/").at(-1)!;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ method, body });
    if (refuseHtml && body.parse_mode === "HTML" && !refused) {
      refused = true;
      return Response.json(
        {
          ok: false,
          error_code: 400,
          description:
            'Bad Request: can\'t parse entities: Unsupported start tag "x" at byte offset 0',
        },
        { status: 400 },
      );
    }
    return Response.json({ ok: true, result: { message_id: 9, date: 0 } });
  };
  const api = new TelegramApi({ token: "123:abc", baseUrl: "http://t", fetch });
  const chat = new TelegramChat("bot", api, 42, new AbortController().signal);
  return { chat, calls };
}

describe("TelegramChat", () => {
  it("sends and edits text as HTML", async () => {
    const { chat, calls } = telegram(false);
    const ref = await chat.send("**hi** <there>");
    await chat.edit(ref, "## done");
    assert.deepEqual(
      calls.map((call) => [call.method, call.body.text, call.body.parse_mode]),
      [
        ["sendMessage", "<b>hi</b> &lt;there&gt;", "HTML"],
        ["editMessageText", "<b>done</b>", "HTML"],
      ],
    );
  });

  it("sends the message again as plain text when Telegram cannot parse it", async () => {
    const { chat, calls } = telegram(true);
    const ref = await chat.send("**hi** [x](https://a.b)");
    assert.equal(ref, 9);
    assert.deepEqual(
      calls.map((call) => [call.body.text, call.body.parse_mode]),
      [
        ['<b>hi</b> <a href="https://a.b">x</a>', "HTML"],
        ["hi x (https://a.b)", undefined],
      ],
    );
  });

  it("cuts a card's text to one message by the length Telegram counts", async () => {
    const { chat, calls } = telegram(false);
    const long = Array.from({ length: 300 }, () => "**word word word**").join("\n\n");
    await chat.sendButtons(long, [{ label: "OK", data: "ok" }]);
    const sent = String(calls[0]!.body.text);
    assert.ok(sent.endsWith("…"));
    assert.ok(telegramLength(long) > 4_096);
    assert.ok(sent.replace(/<[^>]+>/g, "").length <= chat.textLimit);
    assert.equal(sent.split("<b>").length, sent.split("</b>").length);
  });
});
