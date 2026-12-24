export type BoxConvention = "px" | "n1000";

export interface ImageSize {
  width: number;
  height: number;
}

export interface RawBox {
  left: unknown;
  top: unknown;
  right: unknown;
  bottom: unknown;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Convert the two coordinate conventions used by vision models to Jev fractions. */
export function normalizeBox(
  raw: unknown,
  convention: BoxConvention,
  imageSize?: ImageSize,
): { left: number; top: number; right: number; bottom: number } | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const box = raw as RawBox;
  if (!finite(box.left) || !finite(box.top) || !finite(box.right) || !finite(box.bottom))
    return undefined;

  let { left, top, right, bottom } = box;
  if (convention === "n1000") {
    if (
      left < 0 ||
      left > 1000 ||
      top < 0 ||
      top > 1000 ||
      right < 0 ||
      right > 1000 ||
      bottom < 0 ||
      bottom > 1000
    )
      return undefined;
    left /= 1000;
    top /= 1000;
    right /= 1000;
    bottom /= 1000;
  } else {
    if (
      !imageSize ||
      !finite(imageSize.width) ||
      !finite(imageSize.height) ||
      imageSize.width <= 0 ||
      imageSize.height <= 0 ||
      left < 0 ||
      top < 0 ||
      right < 0 ||
      bottom < 0 ||
      right > imageSize.width ||
      bottom > imageSize.height
    )
      return undefined;
    left /= imageSize.width;
    right /= imageSize.width;
    top /= imageSize.height;
    bottom /= imageSize.height;
  }

  if (left < 0 || right > 1 || top < 0 || bottom > 1 || left >= right || top >= bottom)
    return undefined;
  return { left, top, right, bottom };
}

type ImageAsset = { data_base64?: unknown };

function bytesOfBase64(value: string): Buffer | undefined {
  try {
    return Buffer.from(value, "base64");
  } catch {
    return undefined;
  }
}

function pngSize(bytes: Buffer): ImageSize | undefined {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    return undefined;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function isJpegFrameMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function jpegSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++]!;
    if (marker === 0x00) continue;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
      continue;
    if (offset + 1 >= bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (isJpegFrameMarker(marker)) {
      if (length < 7 || offset + 7 >= bytes.length) break;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += length;
  }
  return undefined;
}

function imageSizeOf(asset: ImageAsset): ImageSize | undefined {
  if (typeof asset.data_base64 !== "string") return undefined;
  const bytes = bytesOfBase64(asset.data_base64);
  if (!bytes) return undefined;
  return pngSize(bytes) ?? jpegSize(bytes);
}

/** Read dimensions from the common image formats accepted by decision calls. */
export function imageSizeFromAssets(assets: unknown, assetName?: string): ImageSize | undefined {
  if (assets === null || typeof assets !== "object" || Array.isArray(assets)) return undefined;
  const entries = Object.entries(assets);
  if (assetName !== undefined) {
    const asset = (assets as Record<string, ImageAsset>)[assetName];
    return asset ? imageSizeOf(asset) : undefined;
  }
  for (const [, asset] of entries) {
    const size = imageSizeOf(asset as ImageAsset);
    if (size) return size;
  }
  return undefined;
}
