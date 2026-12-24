/**
 * The cards the bot sends. Every reply is an interactive card, because a
 * card can be patched again and again while a reply streams, where a text
 * message can be edited only a few times and only within a day.
 *
 * Cards are schema 2.0 with `update_multi`, so a patch reaches every viewer.
 * The text, Markdown like every reply, goes in a `markdown` element as
 * `feishuMarkdown` prepares it (tables as lines, Feishu's own tags
 * neutralised). Buttons sit
 * one per row in a `column_set`, as dsh-im's `feishu-cards.mjs` (MIT,
 * xmanrui/dsh-im at 0694642) lays them out, and call back with
 * `{ data }`, which `card.action.trigger` echoes as `action.value`.
 */

import { clipMarkdown } from "@phi-ai/athena-plugin-sdk/im-helpers";

import { feishuMarkdown } from "./feishu-markdown";

/** Feishu refuses a card over 30 KB; this leaves room for the request around it. */
export const CARD_MAX_BYTES = 28 * 1024;

const encoder = new TextEncoder();

function textElement(text: string) {
  // An empty element is refused; a space keeps the card valid.
  return { tag: "markdown", content: feishuMarkdown(text).trim() || " " };
}

function buttonRow(button: { label: string; data: string }) {
  return {
    tag: "column_set",
    flex_mode: "none",
    columns: [
      {
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [
          {
            tag: "button",
            text: { tag: "plain_text", content: button.label },
            type: "default",
            width: "fill",
            behaviors: [{ type: "callback", value: { data: button.data } }],
          },
        ],
      },
    ],
  };
}

function cardJson(text: string, buttons: Array<{ label: string; data: string }>): string {
  return JSON.stringify({
    schema: "2.0",
    config: { update_multi: true },
    body: { elements: [textElement(text), ...buttons.map(buttonRow)] },
  });
}

/**
 * A card's `content`: `text` with `buttons` under it, the text cut between
 * blocks (with an ellipsis) until the card fits Feishu's size limit.
 */
export function buildCard(
  text: string,
  buttons: Array<{ label: string; data: string }> = [],
): string {
  let body = text;
  for (;;) {
    const json = cardJson(body, buttons);
    const size = encoder.encode(json).byteLength;
    if (size <= CARD_MAX_BYTES || body.length <= 1) return json;
    // Shrink by the share that is over, plus a margin, then measure again.
    const keep = Math.floor(body.length * (CARD_MAX_BYTES / size) * 0.95);
    body = clipMarkdown(body, Math.max(2, keep));
  }
}
