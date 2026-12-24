/**
 * Splitting reply text for a platform's per-message limit.
 *
 * Ported in spirit from dsh-im's `telegram-rich-message.mjs` `splitText`
 * (MIT, xmanrui/dsh-im at 0694642): cut at a newline or a space in the
 * second half of a chunk when there is one, and never inside a surrogate
 * pair. Lengths are UTF-16 units, which is what Telegram counts.
 */

/** Below Telegram's 4096 so an edit never trips the limit on a boundary. */
export const DEFAULT_CHUNK_LIMIT = 4_000;

export function splitText(value: string, limit = DEFAULT_CHUNK_LIMIT): string[] {
  if (!Number.isInteger(limit) || limit < 2) {
    throw new RangeError("A chunk limit must be an integer of at least 2");
  }
  if (!value) return [];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < value.length) {
    if (value.length - offset <= limit) {
      chunks.push(value.slice(offset));
      break;
    }
    let end = offset + limit;
    // Never end between the two halves of a surrogate pair.
    if (isLowSurrogate(value.charCodeAt(end))) end -= 1;
    const minimum = offset + Math.floor(limit / 2);
    for (let index = end - 1; index >= minimum; index -= 1) {
      const code = value.charCodeAt(index);
      if (code === 0x0a || code === 0x20) {
        end = index + 1;
        break;
      }
    }
    chunks.push(value.slice(offset, end));
    offset = end;
  }
  return chunks;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
