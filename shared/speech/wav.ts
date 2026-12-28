import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";

/** What Athena plays. */
const RATE = 24_000;
/** Samples looked at on each side of a new one, before any narrowing. */
const REACH = 24;

/**
 * The sound of a whole WAV file as Athena takes it: PCM16, mono, 24 kHz. For a
 * vendor whose rate is only known from the file.
 */
export function soundOfWav(file: Uint8Array): Uint8Array {
  const { rate, samples } = read(file);
  const made = rate === RATE ? samples : resampled(samples, rate);
  const sound = new DataView(new ArrayBuffer(made.length * 2));
  made.forEach((sample, i) =>
    sound.setInt16(i * 2, Math.max(-32_768, Math.min(32_767, Math.round(sample))), true),
  );
  return new Uint8Array(sound.buffer);
}

function read(file: Uint8Array): { rate: number; samples: Float64Array } {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const name = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  let shape: { kind: number; channels: number; rate: number } | undefined;
  if (name(0) === "RIFF" && name(8) === "WAVE")
    for (let at = 12; at + 8 <= file.length;) {
      const size = view.getUint32(at + 4, true);
      const start = at + 8;
      if (name(at) === "fmt " && start + 16 <= file.length) {
        const format = view.getUint16(start, true);
        const bits = view.getUint16(start + 14, true);
        // The longer form names the same formats further on.
        const plain =
          format === 0xfffe && start + 26 <= file.length
            ? view.getUint16(start + 24, true)
            : format;
        shape = {
          kind: plain * 100 + bits,
          channels: view.getUint16(start + 2, true),
          rate: view.getUint32(start + 4, true),
        };
      }
      if (name(at) === "data") {
        if (!shape) break;
        // A server that streams writes 0, or more than there is.
        const end = size === 0 ? file.length : Math.min(start + size, file.length);
        return { rate: shape.rate, samples: mono(view, start, end, shape) };
      }
      at = start + size + (size % 2);
    }
  throw new SpeechError("unsupported", "not a WAV file");
}

const PCM16 = 116;
const FLOAT32 = 332;

function mono(
  view: DataView,
  start: number,
  end: number,
  { kind, channels, rate }: { kind: number; channels: number; rate: number },
): Float64Array {
  if ((kind !== PCM16 && kind !== FLOAT32) || channels < 1 || rate < 8000 || rate > 192_000)
    throw new SpeechError("unsupported", "kind of WAV file");
  const width = kind === PCM16 ? 2 : 4;
  const samples = new Float64Array(Math.floor((end - start) / (width * channels)));
  for (let i = 0; i < samples.length; i++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) {
      const at = start + (i * channels + channel) * width;
      sum += kind === PCM16 ? view.getInt16(at, true) : view.getFloat32(at, true) * 32_768;
    }
    samples[i] = sum / channels;
  }
  return samples;
}

/**
 * By a windowed sinc. New samples fall on the same few places among the old
 * ones again and again, so each place is worked out once.
 */
function resampled(samples: Float64Array, rate: number): Float64Array {
  let [a, b] = [rate, RATE];
  while (b) [a, b] = [b, a % b];
  const step = rate / a;
  const places = RATE / a;
  // Tones above what 24 kHz holds must go, or they are heard as other ones.
  const kept = Math.min(1, RATE / rate) * 0.95;
  const reach = Math.ceil(REACH / kept);
  const weights = Array.from({ length: places }, (_, place) => {
    const after = place / places;
    const all = Array.from({ length: 2 * reach }, (_, i) => {
      const away = i - (reach - 1) - after;
      const turn = Math.PI * away * kept;
      const sinc = away === 0 ? 1 : Math.sin(turn) / turn;
      return sinc * Math.cos((Math.PI * away) / (2 * reach)) ** 2;
    });
    const sum = all.reduce((x, y) => x + y);
    return all.map((weight) => weight / sum);
  });
  return Float64Array.from({ length: Math.floor((samples.length * places) / step) }, (_, i) => {
    const from = Math.floor((i * step) / places) - (reach - 1);
    return weights[(i * step) % places]!.reduce(
      (sum, weight, at) => sum + weight * (samples[from + at] ?? 0),
      0,
    );
  });
}
