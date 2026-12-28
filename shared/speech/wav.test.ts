import assert from "node:assert/strict";
import { test } from "node:test";
import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { wavFile } from "../../test-support/wav";
import { soundOfWav } from "./wav";

const samples = (sound: Uint8Array) => {
  const view = new DataView(sound.buffer, sound.byteOffset, sound.byteLength);
  return Array.from({ length: sound.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true));
};
const tone = (rate: number, hertz: number, seconds = 0.5) =>
  Array.from({ length: rate * seconds }, (_, i) =>
    Math.round(10_000 * Math.sin((2 * Math.PI * hertz * i) / rate)),
  );
/** How far two sounds are apart, leaving out where they begin and end. */
const farthest = (made: number[], wanted: number[]) =>
  Math.max(...wanted.slice(200, -200).map((sample, i) => Math.abs(sample - made[i + 200]!)));

test("sound at Athena's own rate is taken as it is", () => {
  const sound = [0, 1, -1, 32_767, -32_768];
  assert.deepEqual(samples(soundOfWav(wavFile(sound))), sound);
});

test("other rates become 24 kHz and stay the same tone", () => {
  for (const rate of [8000, 16_000, 22_050, 32_000, 44_100, 48_000]) {
    const made = samples(soundOfWav(wavFile(tone(rate, 440), { rate })));
    assert.ok(Math.abs(made.length - 12_000) <= 2, `${rate}: ${made.length}`);
    const off = farthest(made.slice(0, 12_000), tone(24_000, 440));
    assert.ok(off < 60, `${rate}: ${off}`);
  }
});

test("what 24 kHz cannot hold is left out, not heard as another tone", () => {
  const made = samples(soundOfWav(wavFile(tone(48_000, 16_000), { rate: 48_000 })));
  const loudest = Math.max(...made.slice(200, -200).map(Math.abs));
  assert.ok(loudest < 150, `${loudest}`);
});

test("two channels become one, and floating point becomes whole numbers", () => {
  const stereo = wavFile([100, 300, -100, -300], { channels: 2 });
  assert.deepEqual(samples(soundOfWav(stereo)), [200, -200]);
  const float = wavFile([0, 0.5, -1, 2], { float: true });
  assert.deepEqual(samples(soundOfWav(float)), [0, 16_384, -32_768, 32_767]);
});

test("a server that streams does not know the size beforehand", () => {
  for (const size of [0, 0xffffffff])
    assert.deepEqual(samples(soundOfWav(wavFile([5, 6, 7], { size }))), [5, 6, 7]);
});

test("other parts of the file are passed over", () => {
  assert.deepEqual(samples(soundOfWav(wavFile([5, 6], { extra: true }))), [5, 6]);
});

test("what is not such a file is not played", () => {
  for (const bytes of [
    new Uint8Array(),
    new TextEncoder().encode("ID3 an MP3 instead of what was asked for ......"),
    wavFile([1, 2]).slice(0, 30),
    wavFile([1, 2], { rate: 0 }),
  ])
    assert.throws(
      () => soundOfWav(bytes),
      (error: unknown) => error instanceof SpeechError && error.code === "unsupported",
    );
});
