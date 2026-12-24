/**
 * Markdown as Telegram shows it: the HTML subset of `parse_mode: "HTML"`
 * (`b`, `i`, `s`, `code`, `pre`, `a`, `blockquote`), or plain text for a
 * message Telegram refused to parse.
 *
 * - Headings are bold lines; list items are `•` / `1.` lines, nested ones
 *   indented; task items are ☐ / ☑.
 * - Tables, which Telegram cannot show, are a line per row (`tableLines`).
 * - Only `&`, `<` and `>` (and `"` in a link) are escaped; every tag is
 *   written here, so the HTML is always balanced, and code holds no tags.
 * - Links open only for `http(s)`, `mailto` and `tg`; others stay text.
 * - Telegram counts a message's length after parsing, so the plain text is
 *   what a message is measured by (a link's address counts too, which errs
 *   on the short side).
 */
import {
  parseMarkdown,
  safeHref,
  tableLines,
  type Block,
  type Inline,
} from "@phi-ai/athena-plugin-sdk/im-helpers";

interface Markup {
  escape(text: string): string;
  bold(inner: string): string;
  italic(inner: string): string;
  strike(inner: string): string;
  code(text: string): string;
  pre(text: string, lang: string): string;
  link(href: string, inner: string, text: string): string;
  quote(inner: string): string;
}

export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const HTML: Markup = {
  escape: escapeTelegramHtml,
  bold: (inner) => (inner ? `<b>${inner}</b>` : ""),
  italic: (inner) => (inner ? `<i>${inner}</i>` : ""),
  strike: (inner) => (inner ? `<s>${inner}</s>` : ""),
  code: (text) => (text ? `<code>${escapeTelegramHtml(text)}</code>` : ""),
  pre: (text, lang) =>
    /^[\w#+.-]+$/.test(lang)
      ? `<pre><code class="language-${lang}">${escapeTelegramHtml(text)}</code></pre>`
      : `<pre>${escapeTelegramHtml(text)}</pre>`,
  link: (href, inner) =>
    `<a href="${escapeTelegramHtml(href).replace(/"/g, "&quot;")}">${inner || escapeTelegramHtml(href)}</a>`,
  quote: (inner) => `<blockquote>${inner}</blockquote>`,
};

const PLAIN: Markup = {
  escape: (text) => text,
  bold: (inner) => inner,
  italic: (inner) => inner,
  strike: (inner) => inner,
  code: (text) => text,
  pre: (text) => text,
  link: (href, inner, text) => (!text || text === href ? href : `${inner} (${href})`),
  quote: (inner) =>
    inner
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n"),
};

/** Markdown as the HTML Telegram's `parse_mode: "HTML"` reads. */
export function telegramHtml(markdown: string): string {
  return renderBlocks(parseMarkdown(markdown), HTML, 0, false).trim();
}

/** Markdown as plain text, for a message sent without a parse mode. */
export function telegramPlain(markdown: string): string {
  return renderBlocks(parseMarkdown(markdown), PLAIN, 0, false).trim();
}

/** How long Telegram counts the message `markdown` becomes. */
export function telegramLength(markdown: string): number {
  return telegramPlain(markdown).length;
}

function renderBlocks(
  blocks: readonly Block[],
  markup: Markup,
  depth: number,
  inQuote: boolean,
  separator = "\n\n",
): string {
  return blocks
    .map((block) => renderBlock(block, markup, depth, inQuote))
    .filter((text) => text.length > 0)
    .join(separator);
}

function renderBlock(block: Block, markup: Markup, depth: number, inQuote: boolean): string {
  switch (block.kind) {
    case "paragraph":
      return renderInline(block.children, markup);
    case "heading":
      return markup.bold(renderInline(block.children, markup));
    case "code":
      return markup.pre(block.text.replace(/\n$/, ""), block.lang);
    case "quote": {
      const inner = renderBlocks(block.blocks, markup, depth, true);
      // Telegram refuses a quote inside a quote: the inner one is flattened.
      return inQuote || !inner ? inner : markup.quote(inner);
    }
    case "list":
      return renderList(block, markup, depth, inQuote);
    case "table":
      return tableLines(block.header, block.rows, {
        cell: (children) => renderInline(children, markup),
        bold: (value) => markup.bold(value),
        text: (value) => markup.escape(value),
        join: (values) => values.join(""),
        empty: (value) => value.trim().length === 0,
      }).join("\n");
    case "rule":
      return "──────";
  }
}

function renderList(
  list: Extract<Block, { kind: "list" }>,
  markup: Markup,
  depth: number,
  inQuote: boolean,
): string {
  const indent = "    ".repeat(depth);
  return list.items
    .map((item, index) => {
      const marker =
        item.checked !== undefined
          ? item.checked
            ? "☑"
            : "☐"
          : list.ordered
            ? `${list.start + index}.`
            : depth === 0
              ? "•"
              : "◦";
      const lines: string[] = [];
      for (const block of item.blocks) {
        if (block.kind === "list") {
          lines.push(renderList(block, markup, depth + 1, inQuote));
          continue;
        }
        const text = renderBlock(block, markup, depth + 1, inQuote);
        if (!text) continue;
        const continued = text.replace(/\n/g, `\n${indent}  `);
        lines.push(lines.length === 0 ? continued : `${indent}  ${continued}`);
      }
      const [first = "", ...rest] = lines;
      return [`${indent}${marker} ${first}`.trimEnd(), ...rest].join("\n");
    })
    .join("\n");
}

function renderInline(children: readonly Inline[], markup: Markup): string {
  return children
    .map((inline) => {
      switch (inline.kind) {
        case "text":
          return markup.escape(inline.text);
        case "break":
          return "\n";
        case "code":
          return markup.code(inline.text);
        case "strong":
          return markup.bold(renderInline(inline.children, markup));
        case "em":
          return markup.italic(renderInline(inline.children, markup));
        case "del":
          return markup.strike(renderInline(inline.children, markup));
        case "link": {
          const inner = renderInline(inline.children, markup);
          const href = safeHref(inline.href);
          if (!href) return inner;
          return markup.link(href, inner, plainText(inline.children));
        }
      }
    })
    .join("");
}

function plainText(children: readonly Inline[]): string {
  return renderInline(children, PLAIN);
}
