const DEFAULT_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;

function ratio(value: string | undefined, separator: string): number {
  const parts = value?.split(separator);
  if (parts?.length !== 2) return NaN;
  const [width, height] = parts.map(Number);
  if (!width || !height || width <= 0 || height <= 0) return NaN;
  const result = width / height;
  return Number.isFinite(result) ? result : NaN;
}

export function pixelSize(aspectRatio: string | undefined, allowed?: readonly string[]): string {
  const requested = ratio(aspectRatio, ":") || 1;
  let nearest: string | undefined;
  let distance = Infinity;
  for (const size of allowed ?? DEFAULT_SIZES) {
    // Compare on a log scale so a ratio and its mirror pick mirrored sizes.
    const delta = Math.abs(Math.log(ratio(size, "x") / requested));
    if (delta < distance) {
      nearest = size;
      distance = delta;
    }
  }
  return nearest ?? pixelSize(aspectRatio, DEFAULT_SIZES);
}
