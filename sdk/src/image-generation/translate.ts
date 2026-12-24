import type { RequestKind } from "../model-provider";
import { ImageTranslateError } from "./errors";
import { pixelSize } from "./sizes";
import type { ImageApi, ImageBytes, ImageReferences, ImageRequest } from "./types";

function dataUrl(image: ImageBytes): string {
  return `data:${image.mimeType};base64,${image.base64}`;
}

function imageUrl(image: ImageBytes) {
  return { type: "image_url", image_url: { url: dataUrl(image) } };
}

export function toWire(
  api: Exclude<ImageApi, "native">,
  model: string,
  req: ImageRequest,
  opts: { references: ImageReferences; sizes?: readonly string[] },
): { kind: RequestKind; path: string; body: unknown } {
  const references = req.references ?? [];
  if (references.length && opts.references === "none")
    throw new ImageTranslateError("model_cannot_use_references");

  const size =
    req.aspectRatio === undefined ? {} : { size: pixelSize(req.aspectRatio, opts.sizes) };
  const parameters = {
    ...(req.quality !== undefined && { quality: req.quality }),
    ...(req.background !== undefined && { background: req.background }),
    ...(req.outputFormat !== undefined && { output_format: req.outputFormat }),
  };

  switch (api) {
    case "images": {
      const common = {
        model,
        prompt: req.prompt,
        ...parameters,
        ...(req.n !== undefined && req.n > 1 && { n: req.n }),
      };
      if (opts.references === "edits" && references.length)
        return {
          kind: "images.edit",
          path: "/images/edits",
          body: { ...common, ...size, images: references },
        };
      return {
        kind: "images",
        path: "/images/generations",
        body: {
          ...common,
          ...(opts.references === "input-references"
            ? {
                ...(req.aspectRatio !== undefined && {
                  aspect_ratio: req.aspectRatio,
                }),
                ...(references.length && {
                  input_references: references.map(imageUrl),
                }),
              }
            : size),
        },
      };
    }
    case "chat":
      return {
        kind: "chat",
        path: "/chat/completions",
        body: {
          model,
          messages: [
            {
              role: "user",
              content: references.length
                ? [{ type: "text", text: req.prompt }, ...references.map(imageUrl)]
                : req.prompt,
            },
          ],
          modalities: ["image", "text"],
          ...(req.aspectRatio !== undefined || req.imageSize !== undefined
            ? {
                image_config: {
                  ...(req.aspectRatio !== undefined && {
                    aspect_ratio: req.aspectRatio,
                  }),
                  ...(req.imageSize !== undefined && {
                    image_size: req.imageSize,
                  }),
                },
              }
            : {}),
        },
      };
    case "responses-tool":
      return {
        kind: "responses",
        path: "/responses",
        body: {
          model,
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: req.prompt },
                ...references.map((image) => ({
                  type: "input_image",
                  image_url: dataUrl(image),
                })),
              ],
            },
          ],
          tools: [{ type: "image_generation", ...size, ...parameters }],
          tool_choice: { type: "image_generation" },
        },
      };
  }
}
