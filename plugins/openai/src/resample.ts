/** Samples looked at on each side of a new one. */
const REACH = 16;
const SPAN = 2 * REACH;

/** Where three new samples lie among two old ones, and what each is made of. */
const PLACES = [
  { skip: 0, weights: weights(0) },
  { skip: 0, weights: weights(2 / 3) },
  { skip: 1, weights: weights(1 / 3) },
];

/** A windowed sinc around a place that is `after` the middle sample. */
function weights(after: number): number[] {
  const all = Array.from({ length: SPAN }, (_, i) => {
    const away = i - (REACH - 1) - after;
    if (away === 0) return 1;
    const sinc = Math.sin(Math.PI * away) / (Math.PI * away);
    return sinc * Math.cos((Math.PI * away) / SPAN) ** 2;
  });
  const sum = all.reduce((a, b) => a + b);
  return all.map((weight) => weight / sum);
}

/** PCM16 from 16 kHz, as Athena records it, to the 24 kHz OpenAI takes. */
export function to24kHz(): TransformStream<Uint8Array, Uint8Array> {
  let bytes = new Uint8Array();
  let samples: number[] = Array.from({ length: REACH - 1 }, () => 0);

  function add(sound: Uint8Array): Uint8Array {
    bytes = new Uint8Array(Buffer.concat([bytes, sound]));
    const view = new DataView(bytes.buffer);
    let read = 0;
    for (; read + 2 <= bytes.length; read += 2) samples.push(view.getInt16(read, true));
    bytes = bytes.slice(read);

    const pairs = Math.max(0, Math.floor((samples.length - SPAN + 1) / 2));
    const made = new DataView(new ArrayBuffer(pairs * 6));
    for (let pair = 0; pair < pairs; pair++)
      PLACES.forEach(({ skip, weights }, i) => {
        const from = pair * 2 + skip;
        let sum = 0;
        for (let at = 0; at < SPAN; at++) sum += weights[at]! * samples[from + at]!;
        const sample = Math.max(-32_768, Math.min(32_767, Math.round(sum)));
        made.setInt16(pair * 6 + i * 2, sample, true);
      });
    samples = samples.slice(pairs * 2);
    return new Uint8Array(made.buffer);
  }

  return new TransformStream({
    transform(sound, controller) {
      const made = add(sound);
      if (made.length > 0) controller.enqueue(made);
    },
    flush(controller) {
      const made = add(new Uint8Array((REACH + 1) * 2));
      if (made.length > 0) controller.enqueue(made);
    },
  });
}
