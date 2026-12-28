/**
 * As long as the longest tag the vendor shows, "[Low, steady voice, restrained
 * urgency]". On 2026-12-24 `eleven_v4`, given a hundred characters in brackets,
 * said the line up to four times:
 * https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices#prompting-eleven-v4
 */
const MOST = 40;

/** A Chinese character says about as much as three letters. */
const lengthOf = (words: string): number =>
  words.length + 2 * (words.match(/\p{Script=Han}/gu)?.length ?? 0);

/**
 * How to say a line, as the vendor's tag: the first few words of `direction`,
 * which begins with what is particular to the line. Empty when it has none that
 * are few enough.
 */
export function tagOf(direction: string): string {
  const first = direction
    .replace(/[[\]]/g, "")
    .split(/[.。!！?？;；\n]/)
    .map((sentence) => sentence.trim())
    .find(Boolean);
  if (!first || lengthOf(first) <= MOST) return first ?? "";
  // Whole phrases, or else whole words of the first.
  for (const end of [/[,，、:：]/g, /\s/g]) {
    const fits = [...first.matchAll(end)]
      .map(({ index }) => first.slice(0, index).trim())
      .filter((part) => part && lengthOf(part) <= MOST)
      .at(-1);
    if (fits) return fits;
  }
  return "";
}
