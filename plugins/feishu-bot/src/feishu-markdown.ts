/**
 * Markdown as a Feishu card's `markdown` element shows it. The card renders
 * Markdown itself, so a reply goes out as written, block by block, except:
 *
 * - a table becomes a line per row (`tableMarkdown`);
 * - every `<` outside code becomes `&lt;` (`escapeAngles`), so the card
 *   never reads Feishu's own tags (`<at id=all>`, `<font color=…>`,
 *   `<link>`, …) out of a model's words, nor any HTML. Code is left alone:
 *   the card shows it as written.
 */
import { escapeAngles, rewriteMarkdown, tableMarkdown } from "@phi-ai/athena-plugin-sdk/im-helpers";

export function feishuMarkdown(markdown: string): string {
  return escapeAngles(
    rewriteMarkdown(markdown, (raw, block) =>
      block.kind === "table" ? tableMarkdown(block) : raw,
    ),
  );
}
