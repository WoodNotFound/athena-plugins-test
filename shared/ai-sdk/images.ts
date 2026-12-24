import type { ImageModelV4, SharedV4ProviderOptions } from "@ai-sdk/provider";
import type {
  ImageBytes,
  ImageRequest,
  ImageResult,
} from "@phi-ai/athena-plugin-sdk/image-generation";

import type { SdkContext } from "./fetch";
import { answered, bytesOf, fieldsOf, invalid, sentWith } from "./media";
import type { VendorCall } from "./responses";

export interface ImageOptions {
  model(id: string, context: SdkContext): ImageModelV4;
  /**
   * imageSize, quality, background and outputFormat in the vendor's own
   * options. `downgraded` names those it has nothing for.
   */
  settings?(
    request: ImageRequest,
    model: string,
  ): { options?: SharedV4ProviderOptions; downgraded?: readonly string[] };
}

export async function answerImage(call: VendorCall, options: ImageOptions): Promise<Response> {
  const request = fieldsOf(call.body) as unknown as ImageRequest;
  if (typeof request.prompt !== "string" || !request.prompt) invalid("prompt must be a text");
  const model = options.model(call.model, call.link.context);
  const { maxImagesPerCall: most } = model;
  const limit = (typeof most === "function" ? await most({ modelId: model.modelId }) : most) ?? 1;
  const own = options.settings?.(request, call.model) ?? {
    downgraded: (["imageSize", "quality", "background", "outputFormat"] as const).filter(
      (name) => request[name] !== undefined,
    ),
  };
  const images: ImageBytes[] = [];
  const warnings = [];
  for (let left = request.n ?? 1; left > 0; left -= limit) {
    const result = await model.doGenerate({
      ...sentWith(call),
      prompt: request.prompt,
      n: Math.min(limit, left),
      size: undefined,
      aspectRatio: request.aspectRatio as `${number}:${number}` | undefined,
      seed: undefined,
      files: request.references?.map(({ mimeType, base64 }) => ({
        type: "file",
        mediaType: mimeType,
        data: base64,
      })),
      mask: undefined,
      providerOptions: own.options ?? {},
    });
    for (const image of result.images) images.push(await pictureOf(image, call.link.context));
    warnings.push(...result.warnings);
  }
  answered(call, warnings, own.downgraded);
  return Response.json({ images } satisfies ImageResult);
}

async function pictureOf(image: string | Uint8Array, context: SdkContext): Promise<ImageBytes> {
  const bytes =
    typeof image === "string" && /^https?:/i.test(image)
      ? Buffer.from((await context.download(image)).bytes)
      : bytesOf(image);
  const mimeType = typeOf(bytes);
  if (!mimeType) throw new Error("invalid_image_response");
  return { mimeType, base64: bytes.toString("base64") };
}

/** By its first bytes: what a vendor states is not always so. */
function typeOf(bytes: Buffer): ImageBytes["mimeType"] | undefined {
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("RIFF") && start.endsWith("WEBP")) return "image/webp";
  return undefined;
}
