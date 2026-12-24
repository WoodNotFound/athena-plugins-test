import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AngleEscaper,
  clipMarkdown,
  decodeEntities,
  escapeAngles,
  fenceFor,
  parseMarkdown,
  rewriteMarkdown,
  safeHref,
  splitMarkdown,
  tableMarkdown,
  type Block,
} from "./markdown";

function only(markdown: string): Block {
  const blocks = parseMarkdown(markdown);
  assert.equal(blocks.length, 1, JSON.stringify(blocks));
  return blocks[0]!;
}

describe("parseMarkdown", () => {
  it("reads headings, lists, quotes, code, tables and rules", () => {
    const kinds = parseMarkdown(
      "# T\n\npara\n\n- a\n- b\n\n> q\n\n```js\nx\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n---\n",
    ).map((block) => block.kind);
    assert.deepEqual(kinds, ["heading", "paragraph", "list", "quote", "code", "table", "rule"]);
  });

  it("keeps a line break inside a paragraph", () => {
    assert.deepEqual(only("one\ntwo"), {
      kind: "paragraph",
      children: [{ kind: "text", text: "one" }, { kind: "break" }, { kind: "text", text: "two" }],
    });
  });

  it("strikes through only with two tildes", () => {
    assert.deepEqual(only("~~gone~~ in ~5 min~"), {
      kind: "paragraph",
      children: [
        { kind: "del", children: [{ kind: "text", text: "gone" }] },
        { kind: "text", text: " in ~5 min~" },
      ],
    });
  });

  it("reads raw HTML and entities as the text they show", () => {
    assert.deepEqual(only("<b>x</b> Tom &amp; Jerry &#169;"), {
      kind: "paragraph",
      children: [{ kind: "text", text: "<b>x</b> Tom & Jerry ©" }],
    });
    assert.deepEqual(only("<div>\nhi\n</div>"), {
      kind: "paragraph",
      children: [{ kind: "text", text: "<div>\nhi\n</div>" }],
    });
  });

  it("reads unfinished text as it stands while a reply streams", () => {
    assert.deepEqual(only("Here is **bold te"), {
      kind: "paragraph",
      children: [{ kind: "text", text: "Here is **bold te" }],
    });
    assert.deepEqual(only("```py\nprint(1)\n"), {
      kind: "code",
      lang: "py",
      text: "print(1)",
    });
    const table = only("| A | B |\n|---|---|\n");
    assert.equal(table.kind, "table");
    assert.deepEqual(table.kind === "table" ? table.rows : null, []);
  });

  it("reads task items and an ordered list's start", () => {
    const list = only("3. [x] done\n4. [ ] todo");
    assert.equal(list.kind, "list");
    if (list.kind !== "list") return;
    assert.equal(list.ordered, true);
    assert.equal(list.start, 3);
    assert.deepEqual(
      list.items.map((item) => item.checked),
      [true, false],
    );
  });
});

describe("tableMarkdown", () => {
  it("writes a line per row, the first cell bold and the rest labelled", () => {
    const table = only(
      "| Name | Role | Team |\n|---|---|---|\n| Ada | Lead | Core |\n| Bo |  | Web |",
    );
    assert.equal(table.kind, "table");
    if (table.kind !== "table") return;
    assert.equal(tableMarkdown(table), "• **Ada** — Role: Lead · Team: Core\n• **Bo** — Team: Web");
  });

  it("shows the header of a table whose rows have not arrived", () => {
    const table = only("| Name | Role |\n|---|---|");
    if (table.kind !== "table") assert.fail(table.kind);
    assert.equal(tableMarkdown(table), "**Name · Role**");
  });
});

describe("rewriteMarkdown", () => {
  it("keeps every block as written unless replaced, and the breaks between", () => {
    const source = "# A\n\ntext\n\n\n- x\n";
    assert.equal(
      rewriteMarkdown(source, (raw) => raw),
      source,
    );
    assert.equal(
      rewriteMarkdown(source, (raw, block) => (block.kind === "heading" ? "HEAD" : raw)),
      "HEAD\n\ntext\n\n\n- x\n",
    );
  });
});

describe("splitMarkdown", () => {
  it("keeps a text that fits whole", () => {
    assert.deepEqual(splitMarkdown("**a** b", 10), ["**a** b"]);
    assert.deepEqual(splitMarkdown("  \n", 10), []);
  });

  it("cuts between blocks, never inside one that fits", () => {
    const text = "first paragraph\n\n**second** one\n\nthird";
    assert.deepEqual(splitMarkdown(text, 32), ["first paragraph\n\n**second** one", "third"]);
  });

  it("reopens a code block cut across messages, with its language", () => {
    const code = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    const parts = splitMarkdown(`\`\`\`ts\n${code}\n\`\`\``, 40);
    assert.ok(parts.length > 1);
    for (const part of parts) {
      assert.ok(part.length <= 40, part);
      assert.match(part, /^```ts\n[\s\S]*\n```$/);
      const block = only(part);
      assert.equal(block.kind, "code");
    }
    const lines = parts.flatMap((part) => part.split("\n").slice(1, -1));
    assert.equal(lines.join("\n"), code);
  });

  it("reopens an unfinished code block cut while it streams", () => {
    const parts = splitMarkdown("```\naaaa\nbbbb\ncccc\ndddd", 17);
    assert.deepEqual(parts, ["```\naaaa\nbbbb\n```", "```\ncccc\ndddd\n```"]);
  });

  it("repeats a table's header in each part", () => {
    const rows = Array.from({ length: 6 }, (_, i) => `| r${i} | v${i} |`);
    const parts = splitMarkdown(`| K | V |\n|---|---|\n${rows.join("\n")}`, 50);
    assert.ok(parts.length > 1);
    for (const part of parts) {
      assert.ok(part.startsWith("| K | V |\n|---|---|\n"), part);
      assert.equal(only(part).kind, "table");
    }
  });

  it("cuts a long paragraph at a space", () => {
    const parts = splitMarkdown("word ".repeat(20).trim(), 30);
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(part.length <= 30);
    assert.equal(parts.join("").replace(/\s+/g, " "), "word ".repeat(20).trim());
  });

  it("measures parts as the platform counts them", () => {
    // Every character counts double: two blocks together (10) measure 20.
    const measure = (text: string) => text.length * 2;
    const parts = splitMarkdown("aaaa\n\nbbbb\n\ncccc\n\ndddd", 18, measure);
    for (const part of parts) assert.ok(measure(part) <= 18, part);
    assert.deepEqual(parts, ["aaaa", "bbbb", "cccc", "dddd"]);
  });
});

describe("clipMarkdown", () => {
  it("keeps the blocks that fit and says the rest was left out", () => {
    assert.equal(clipMarkdown("short", 10), "short");
    const clipped = clipMarkdown("**one**\n\ntwo two two two", 14);
    assert.equal(clipped, "**one**\n\n…");
  });
});

describe("helpers", () => {
  it("opens only links a chat should open", () => {
    assert.equal(safeHref(" https://a.b/c "), "https://a.b/c");
    assert.equal(safeHref("mailto:a@b.c"), "mailto:a@b.c");
    assert.equal(safeHref("javascript:alert(1)"), undefined);
    assert.equal(safeHref("file:///etc/passwd"), undefined);
  });

  it("decodes the entities people write and leaves others", () => {
    assert.equal(decodeEntities("&lt;a&gt; &amp; &#x41; &bogus;"), "<a> & A &bogus;");
  });

  it("picks a fence longer than any backticks inside", () => {
    assert.equal(fenceFor("plain"), "```");
    assert.equal(fenceFor("has ``` inside"), "````");
  });
});

describe("AngleEscaper", () => {
  it("escapes `<` outside code and leaves code as written", () => {
    assert.equal(
      escapeAngles("a <b> `c <d>` ``e ` <f>`` <g>"),
      "a &lt;b> `c <d>` ``e ` <f>`` &lt;g>",
    );
    assert.equal(escapeAngles("<x>\n```html\n<y>\n```\n<z>"), "&lt;x>\n```html\n<y>\n```\n&lt;z>");
  });

  it("finds a fence inside a quote or a list item", () => {
    assert.equal(
      escapeAngles("> ```\n> <a>\n> ```\n- ```\n  <b>\n  ```\n<c>"),
      "> ```\n> <a>\n> ```\n- ```\n  <b>\n  ```\n&lt;c>",
    );
  });

  it("treats a span still open as code, until its paragraph ends", () => {
    assert.equal(escapeAngles("see `Array<T"), "see `Array<T");
    assert.equal(escapeAngles("a ` b <c>\n\n<d>"), "a ` b <c>\n\n&lt;d>");
  });

  it("gives the same text in any pieces as in one", () => {
    const text = "Hi <!here>, run `npm i <pkg>`:\n\n````sh\n```\n<x>\n````\n\n> <at id=all></at>";
    const whole = escapeAngles(text);
    for (let size = 1; size <= 7; size += 1) {
      const escaper = new AngleEscaper();
      let out = "";
      for (let i = 0; i < text.length; i += size) {
        out += escaper.push(text.slice(i, i + size));
      }
      assert.equal(out, whole, `pieces of ${size}`);
    }
  });
});
