/** A WAV file as a server would make it, right or a little odd. */
export function wavFile(
  samples: number[],
  {
    rate = 24_000,
    channels = 1,
    float = false,
    size,
    extra = false,
  }: {
    rate?: number;
    channels?: number;
    float?: boolean;
    /** The size of the sound that is written down, when it is not the true one. */
    size?: number;
    /** A part of another kind, of an odd length, before the sound. */
    extra?: boolean;
  } = {},
): Uint8Array {
  const width = float ? 4 : 2;
  const sound = Buffer.alloc(samples.length * width);
  samples.forEach((sample, i) =>
    float ? sound.writeFloatLE(sample, i * width) : sound.writeInt16LE(sample, i * width),
  );
  const format = Buffer.alloc(16);
  format.writeUInt16LE(float ? 3 : 1, 0);
  format.writeUInt16LE(channels, 2);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(rate * channels * width, 8);
  format.writeUInt16LE(channels * width, 12);
  format.writeUInt16LE(width * 8, 14);
  const part = (name: string, body: Buffer, stated = body.length) => {
    const head = Buffer.alloc(8);
    head.write(name, 0, "latin1");
    head.writeUInt32LE(stated, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  const body = Buffer.concat([
    Buffer.from("WAVE", "latin1"),
    part("fmt ", format),
    ...(extra ? [part("LIST", Buffer.from("odd"))] : []),
    part("data", sound, size),
  ]);
  return new Uint8Array(part("RIFF", body, size && 0xffffffff));
}
