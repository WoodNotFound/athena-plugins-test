import assert from "node:assert/strict";
import { test } from "node:test";
import { allOf, soundOf } from "../../../test-support/vendor-socket";
import { to24kHz } from "./resample";

/** `seconds` of a tone, as PCM16. */
function tone(rate: number, hertz: number, seconds = 0.1) {
  const samples = Int16Array.from({ length: rate * seconds }, (_, i) =>
    Math.round(12_000 * Math.sin((2 * Math.PI * hertz * i) / rate)),
  );
  return new Uint8Array(samples.buffer);
}
const samplesOf = (bytes: Uint8Array) => new Int16Array(bytes.slice().buffer);
const resampled = async (...chunks: Uint8Array[]) =>
  new Uint8Array(Buffer.concat(await allOf(soundOf(...chunks).pipeThrough(to24kHz()))));

test("a tone is the same tone at the higher rate", async () => {
  for (const hertz of [100, 1000, 3400, 6000]) {
    const got = samplesOf(await resampled(tone(16_000, hertz)));
    const wanted = samplesOf(tone(24_000, hertz));
    assert.equal(got.length, wanted.length);
    // The first and last samples lean on the silence around the sound.
    for (let i = 30; i < got.length - 30; i++)
      assert.ok(
        Math.abs(got[i]! - wanted[i]!) < 120,
        `${hertz} Hz, sample ${i}: ${got[i]} for ${wanted[i]}`,
      );
  }
});

test("how the sound is cut makes no difference, even within a sample", async () => {
  const sound = tone(16_000, 440);
  const whole = await resampled(sound);
  const cuts: Uint8Array[] = [];
  for (let at = 0, size = 1; at < sound.length; at += size, size = (size % 7) + 2)
    cuts.push(sound.subarray(at, at + size));
  assert.deepEqual(await resampled(...cuts), whole);
});

test("the loudest sound does not wrap around", async () => {
  const square = Int16Array.from({ length: 1600 }, (_, i) => (i % 40 < 20 ? 32_767 : -32_768));
  const got = samplesOf(await resampled(new Uint8Array(square.buffer)));
  for (let i = 0; i < got.length; i++) {
    const place = ((i * 2) / 3) % 40;
    if (place > 2 && place < 18) assert.ok(got[i]! > 20_000, `sample ${i}`);
    if (place > 22 && place < 38) assert.ok(got[i]! < -20_000, `sample ${i}`);
  }
});

test("no sound stays no sound", async () => {
  assert.equal((await resampled()).length, 0);
});
