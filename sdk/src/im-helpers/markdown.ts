/**
 * Athena's replies are Markdown, and every text a chat is handed is read as
 * Markdown. This parses it once, with `marked`'s lexer, into
 * a small tree of our own that each channel renders in its platform's
 * format (Telegram's HTML, Feishu's card markdown, Discord's and Slack's
 * Markdown). No other file of the SDK imports `marked`.
 *
 * - Text that is still streaming is valid input: an unclosed `**` stays
 *   literal text, an unclosed fence is code to the end, a table without rows
 *   is its header.
 * - A line break inside a paragraph is a line break, as people expect in a
 *   chat (`breaks`).
 * - Only `~~` strikes through: `~5 min` stays as written.
 * - Raw HTML is text: no channel ever reads a model's tags.
 * - Messages are cut at block boundaries, before rendering (`splitMarkdown`),
 *   so a rendered message never breaks a tag or an entity, and a code fence
 *   or table cut across two messages is reopened in the second.
 */
import { Lexer, type Token, type Tokens } from "marked";

import { splitText } from "./text";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong" | "em" | "del"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "break" };

export interface ListItem {
  /** A task item's box: true when ticked. */
  checked?: boolean;
  blocks: Block[];
}

export type Block =
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "heading"; depth: number; children: Inline[] }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "quote"; blocks: Block[] }
  | {
      kind: "table";
      header: Inline[][];
      rows: Inline[][][];
      /** Each cell as written, for a channel that sends Markdown on. */
      source: { header: string[]; rows: string[][] };
    }
  | { kind: "rule" };

function lex(markdown: string): Token[] {
  return new Lexer({ gfm: true, breaks: true }).lex(markdown);
}

export function parseMarkdown(markdown: string): Block[] {
  return blocksOf(lex(markdown));
}

function blocksOf(tokens: readonly Token[]): Block[] {
  const blocks: Block[] = [];
  for (const token of tokens) {
    const block = blockOf(token);
    if (block) blocks.push(block);
  }
  return blocks;
}

function blockOf(token: Token): Block | undefined {
  switch (token.type) {
    case "space":
    case "def":
    case "checkbox":
      return undefined;
    case "heading": {
      const t = token as Tokens.Heading;
      return { kind: "heading", depth: t.depth, children: inlinesOf(t.tokens) };
    }
    case "paragraph":
    case "text": {
      const t = token as Tokens.Paragraph | Tokens.Text;
      const children =
        "tokens" in t && t.tokens ? inlinesOf(t.tokens) : [{ kind: "text" as const, text: t.text }];
      return { kind: "paragraph", children };
    }
    case "code": {
      const t = token as Tokens.Code;
      const lang = (t.lang ?? "").trim().split(/\s+/)[0] ?? "";
      return { kind: "code", lang, text: t.text };
    }
    case "blockquote":
      return {
        kind: "quote",
        blocks: blocksOf((token as Tokens.Blockquote).tokens),
      };
    case "list": {
      const t = token as Tokens.List;
      const start = typeof t.start === "number" ? t.start : 1;
      return {
        kind: "list",
        ordered: t.ordered,
        start,
        items: t.items.map((item) => ({
          ...(item.task ? { checked: Boolean(item.checked) } : {}),
          blocks: blocksOf(item.tokens),
        })),
      };
    }
    case "table": {
      const t = token as Tokens.Table;
      return {
        kind: "table",
        header: t.header.map((cell) => inlinesOf(cell.tokens)),
        rows: t.rows.map((row) => row.map((cell) => inlinesOf(cell.tokens))),
        source: {
          header: t.header.map((cell) => cell.text.trim()),
          rows: t.rows.map((row) => row.map((cell) => cell.text.trim())),
        },
      };
    }
    case "hr":
      return { kind: "rule" };
    case "html":
      return {
        kind: "paragraph",
        children: [{ kind: "text", text: token.raw.trimEnd() }],
      };
    default:
      return token.raw.trim()
        ? { kind: "paragraph", children: [{ kind: "text", text: token.raw }] }
        : undefined;
  }
}

function inlinesOf(tokens: readonly Token[] | undefined): Inline[] {
  const out: Inline[] = [];
  const push = (inline: Inline): void => {
    const last = out.at(-1);
    if (inline.kind === "text" && last?.kind === "text") {
      last.text += inline.text;
    } else {
      out.push(inline);
    }
  };
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "text": {
        const t = token as Tokens.Text;
        if (t.tokens) for (const inner of inlinesOf(t.tokens)) push(inner);
        else push({ kind: "text", text: decodeEntities(t.text) });
        break;
      }
      case "escape":
        push({ kind: "text", text: (token as Tokens.Escape).text });
        break;
      case "strong":
      case "em":
        push({
          kind: token.type,
          children: inlinesOf((token as Tokens.Strong | Tokens.Em).tokens),
        });
        break;
      case "del": {
        const children = inlinesOf((token as Tokens.Del).tokens);
        // A single `~` (`~5 min`) is how people write "about", not a strike.
        if (token.raw.startsWith("~~")) {
          push({ kind: "del", children });
        } else {
          push({ kind: "text", text: "~" });
          for (const inner of children) push(inner);
          push({ kind: "text", text: "~" });
        }
        break;
      }
      case "codespan":
        push({
          kind: "code",
          text: decodeEntities((token as Tokens.Codespan).text),
        });
        break;
      case "br":
        push({ kind: "break" });
        break;
      case "link": {
        const t = token as Tokens.Link;
        push({ kind: "link", href: t.href, children: inlinesOf(t.tokens) });
        break;
      }
      case "image": {
        const t = token as Tokens.Image;
        push({
          kind: "link",
          href: t.href,
          children: [{ kind: "text", text: t.text || t.href }],
        });
        break;
      }
      default:
        // Raw HTML and anything newer: the characters as written.
        push({ kind: "text", text: token.raw });
    }
  }
  return out;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The entities people and models write (`&amp;`, `&#169;`), as the characters they stand for. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** A link's target, when it is one a chat may open. */
export function safeHref(href: string): string | undefined {
  const value = href.trim();
  return /^(https?:\/\/|mailto:|tg:\/\/)/i.test(value) ? value : undefined;
}

/**
 * A table where a chat cannot show one: a line per row, its first cell in
 * bold and the others labelled with their column, `• **Ada** — Role: Lead ·
 * Team: Core`. Lines read on a phone, where a padded grid would wrap; a
 * table with no rows yet (still streaming) shows its header.
 */
export function tableLines<C, T>(
  header: readonly C[],
  rows: readonly (readonly C[])[],
  parts: {
    cell(value: C): T;
    bold(value: T): T;
    text(value: string): T;
    join(values: T[]): T;
    empty(value: T): boolean;
  },
): T[] {
  const { cell, bold, text, join, empty } = parts;
  if (rows.length === 0) {
    const names = header.map(cell).filter((name) => !empty(name));
    return names.length > 0 ? [bold(joinWith(names, text(" · "), join))] : [];
  }
  return rows.map((row) => {
    const pieces: T[] = [text("• ")];
    const first = row[0] !== undefined ? cell(row[0]) : text("");
    const fields: T[] = [];
    for (let index = 1; index < row.length; index += 1) {
      const value = cell(row[index]!);
      if (empty(value)) continue;
      const label = header[index] !== undefined ? cell(header[index]!) : text("");
      fields.push(empty(label) ? value : join([label, text(": "), value]));
    }
    if (!empty(first)) pieces.push(bold(first));
    if (fields.length > 0) {
      if (!empty(first)) pieces.push(text(" — "));
      pieces.push(joinWith(fields, text(" · "), join));
    }
    return join(pieces);
  });
}

/** `tableLines` as Markdown, from the cells as written. */
export function tableMarkdown(table: Extract<Block, { kind: "table" }>): string {
  return tableLines(table.source.header, table.source.rows, {
    cell: (value) => value,
    // A cell that already has `*` in it is left as written, not nested.
    bold: (value) => (value && !value.includes("*") ? `**${value}**` : value),
    text: (value) => value,
    join: (values) => values.join(""),
    empty: (value) => value.trim().length === 0,
  }).join("\n");
}

function joinWith<T>(values: T[], separator: T, join: (values: T[]) => T): T {
  const out: T[] = [];
  values.forEach((value, index) => {
    if (index > 0) out.push(separator);
    out.push(value);
  });
  return join(out);
}

/**
 * Rewrite a Markdown text block by block, for a channel that shows Markdown
 * itself: `block` gets each top-level block's source (without the line
 * breaks after it, which are kept) and its parsed form, and returns the
 * source to send: the same, or a replacement.
 */
export function rewriteMarkdown(
  markdown: string,
  block: (raw: string, parsed: Block) => string,
): string {
  let out = "";
  for (const token of lex(markdown)) {
    const parsed = blockOf(token);
    if (!parsed) {
      out += token.raw;
      continue;
    }
    const breaks = /\n*$/.exec(token.raw)?.[0] ?? "";
    out += block(token.raw.slice(0, token.raw.length - breaks.length), parsed) + breaks;
  }
  return out;
}

/** The fence that safely wraps `code`: longer than any backtick run inside it. */
export function fenceFor(code: string): string {
  let longest = 0;
  for (const run of code.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * Cut Markdown into messages that each hold at most `limit` once rendered,
 * as `measure` counts a rendered message (by default, its source length).
 * Cuts fall between blocks; a block too long for one message is cut inside
 * (a code block or a table is reopened in each part, other text is cut at a
 * line break or a space). Every part is Markdown that stands on its own.
 */
export function splitMarkdown(
  markdown: string,
  limit: number,
  measure: (markdown: string) => number = (value) => value.length,
): string[] {
  if (!Number.isInteger(limit) || limit < 2) {
    throw new RangeError("A chunk limit must be an integer of at least 2");
  }
  if (!markdown.trim()) return [];
  if (measure(markdown) <= limit) return [markdown];
  const parts: string[] = [];
  let current = "";
  const flush = (): void => {
    if (current.trim()) parts.push(current.trimEnd());
    current = "";
  };
  for (const token of lex(markdown)) {
    const raw = token.raw;
    if (!raw.trim()) {
      current += raw;
      continue;
    }
    const candidate = current + raw;
    if (measure(candidate.trimEnd()) <= limit) {
      current = candidate;
      continue;
    }
    flush();
    if (measure(raw.trimEnd()) <= limit) {
      current = raw;
      continue;
    }
    const pieces = splitBlock(token, limit, measure);
    for (const piece of pieces.slice(0, -1)) parts.push(piece);
    current = pieces.at(-1) ?? "";
  }
  flush();
  return parts;
}

/** One block too long for a message, as parts that each fit. */
function splitBlock(token: Token, limit: number, measure: (markdown: string) => number): string[] {
  if (token.type === "code") {
    const code = token as Tokens.Code;
    const fence = fenceFor(code.text);
    const open = `${fence}${(code.lang ?? "").trim()}\n`;
    const close = `\n${fence}`;
    return packLines(
      code.text.split("\n"),
      limit,
      measure,
      (lines) => `${open}${lines.join("\n")}${close}`,
    );
  }
  if (token.type === "table") {
    const lines = token.raw.trimEnd().split("\n");
    const head = lines.slice(0, 2);
    return packLines(lines.slice(2), limit, measure, (rows) => [...head, ...rows].join("\n"));
  }
  return splitByLength(token.raw.trimEnd(), limit, measure);
}

/**
 * Lines packed into parts, each part `wrap`ped and within the limit; a line
 * too long on its own is cut by length first.
 */
function packLines(
  lines: string[],
  limit: number,
  measure: (markdown: string) => number,
  wrap: (lines: string[]) => string,
): string[] {
  const parts: string[] = [];
  let group: string[] = [];
  for (const line of lines) {
    if (measure(wrap([...group, line])) <= limit) {
      group.push(line);
      continue;
    }
    if (group.length > 0) parts.push(wrap(group));
    group = [];
    if (measure(wrap([line])) <= limit) {
      group = [line];
      continue;
    }
    // One line longer than a message: cut it, leaving room for the wrapper.
    const room = Math.max(2, limit - (measure(wrap([""])) || 0));
    const pieces = splitText(line, room);
    for (const piece of pieces.slice(0, -1)) parts.push(wrap([piece]));
    group = [pieces.at(-1) ?? ""];
  }
  if (group.length > 0) parts.push(wrap(group));
  return parts;
}

/** Text cut at a break, shrinking the cut until each part measures within the limit. */
function splitByLength(
  text: string,
  limit: number,
  measure: (markdown: string) => number,
): string[] {
  let size = limit;
  for (;;) {
    const pieces = splitText(text, size);
    if (size <= 2 || pieces.every((piece) => measure(piece) <= limit)) {
      return pieces;
    }
    size = Math.max(2, Math.floor(size * 0.8));
  }
}

/**
 * The start of `markdown` that fits one message, with an ellipsis when the
 * rest was left out.
 */
export function clipMarkdown(
  markdown: string,
  limit: number,
  measure: (markdown: string) => number = (value) => value.length,
): string {
  if (measure(markdown) <= limit) return markdown;
  const first = splitMarkdown(markdown, Math.max(2, limit - 3), measure)[0];
  return `${first ?? ""}\n\n…`;
}

/**
 * `<` as `&lt;` outside code, read as the text arrives: for a platform that
 * reads its own `<…>` syntax in Markdown (Slack's `<!channel>` and
 * `<@U…>`, Feishu's `<at …>` and `<font …>`) and decodes entities outside
 * code but shows code as written.
 *
 * Code is a fence (three or more backticks starting a line, after any
 * quote or list marker) until its closing fence, or a backtick span until
 * a run of the same length or the paragraph's end. A span not yet closed
 * counts as code, as it most likely is while a reply streams. Each
 * character's fate depends only on what came before it, so the escaped
 * text of a prefix is a prefix of the escaped whole: pieces can be sent as
 * they arrive.
 */
export class AngleEscaper {
  #fence = 0;
  #span = 0;
  #run = 0;
  #lineStart = true;
  #newline = false;

  push(text: string): string {
    let out = "";
    for (const char of text) {
      if (char === "`") {
        this.#run += 1;
        out += char;
        continue;
      }
      if (this.#run > 0) this.#endRun();
      if (char === "\n") {
        // A blank line ends a paragraph, and any span left open in it.
        if (this.#newline && !this.#fence) this.#span = 0;
        this.#newline = true;
        this.#lineStart = true;
      } else {
        if (char !== " " && char !== "\t") this.#newline = false;
        if (!/[ \t>*+\-.\d]/.test(char)) this.#lineStart = false;
      }
      out += char === "<" && !this.#fence && !this.#span ? "&lt;" : char;
    }
    return out;
  }

  #endRun(): void {
    const run = this.#run;
    this.#run = 0;
    if (this.#fence) {
      if (this.#lineStart && run >= this.#fence) this.#fence = 0;
    } else if (this.#span) {
      if (run === this.#span) this.#span = 0;
    } else if (this.#lineStart && run >= 3) {
      this.#fence = run;
    } else {
      this.#span = run;
    }
    this.#lineStart = false;
    this.#newline = false;
  }
}

/** `AngleEscaper` over a whole text. */
export function escapeAngles(text: string): string {
  return new AngleEscaper().push(text);
}
