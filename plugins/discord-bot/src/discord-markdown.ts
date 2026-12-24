/**
 * Markdown as Discord shows it. Discord renders Markdown itself, so a reply
 * goes out as written, block by block, except what Discord cannot show:
 *
 * - a table becomes a line per row (`tableMarkdown`);
 * - a heading below `###` (Discord has three levels) becomes a `###` one.
 *
 * Mentions in the text never ping anyone: every message is sent with
 * `allowed_mentions: { parse: [] }` (`discord-api.ts`).
 */
import { rewriteMarkdown, tableMarkdown } from "@phi-ai/athena-plugin-sdk/im-helpers";

export function discordMarkdown(markdown: string): string {
  return rewriteMarkdown(markdown, (raw, block) => {
    if (block.kind === "table") return tableMarkdown(block);
    if (block.kind === "heading" && block.depth > 3) {
      return raw.replace(/^ {0,3}#{4,6}(?=\s|$)/, "###");
    }
    return raw;
  });
}

/** How long Discord counts the message `markdown` becomes. */
export function discordLength(markdown: string): number {
  return discordMarkdown(markdown).length;
}
