import { ImageResponseError } from "./errors";
import type { ImageApi } from "./types";

type WireImage = { base64: string; mimeType?: string } | { url: string };
interface WireResult {
  images: WireImage[];
  text?: string;
  revisedPrompt?: string;
  usage?: unknown;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// Keep the repeated part flat so the regex can handle an entire image.
export function isImageBase64(value: string): boolean {
  return value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}(?![\s\S])/.test(value);
}

function fromUrl(value: unknown): WireImage {
  const url = string(value);
  if (!url) throw new ImageResponseError("missing_image_url");
  if (!/^data:/i.test(url)) return { url };
  const prefix = /^data:([^;,]+);base64,/i.exec(url);
  const base64 = prefix && url.slice(prefix[0].length);
  if (!prefix?.[1] || !base64 || !isImageBase64(base64))
    throw new ImageResponseError("invalid_data_url");
  return { mimeType: prefix[1], base64 };
}

export function fromWire(
  api: Exclude<ImageApi, "native">,
  payload: unknown,
  maxImages?: number,
): WireResult {
  const body = object(payload);
  let images: WireImage[];
  let text: string | undefined;
  let revisedPrompt: string | undefined;
  switch (api) {
    case "images":
      images = array(body.data)
        .slice(0, maxImages)
        .map((value) => {
          const item = object(value);
          revisedPrompt ??= string(item.revised_prompt);
          const base64 = string(item.b64_json);
          return base64 ? { base64 } : fromUrl(item.url);
        });
      break;
    case "chat": {
      const message = object(object(array(body.choices)[0]).message);
      text = string(message.content);
      images = array(message.images)
        .slice(0, maxImages)
        .map((value) => fromUrl(object(object(value).image_url).url));
      break;
    }
    case "responses-tool": {
      const output = array(body.output).map(object);
      images = [];
      const texts: string[] = [];
      for (const item of output) {
        if (item.type === "image_generation_call") {
          const base64 = string(item.result);
          if (base64 && (maxImages === undefined || images.length < maxImages)) {
            images.push({ base64 });
            revisedPrompt ??= string(item.revised_prompt);
          }
        } else if (item.type === "message") {
          for (const content of array(item.content).map(object)) {
            const part = string(content.text);
            if (content.type === "output_text" && part) texts.push(part);
          }
        }
      }
      text = texts.join("\n") || undefined;
      break;
    }
  }
  if (!images.length) throw new ImageResponseError("missing_images");
  return {
    images,
    ...(text !== undefined && { text }),
    ...(revisedPrompt !== undefined && { revisedPrompt }),
    ...(body.usage !== undefined && { usage: body.usage }),
  };
}
