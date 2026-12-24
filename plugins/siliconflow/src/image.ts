import { APICallError, type ImageModelV4 } from "@ai-sdk/provider";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";
import type { ImageRequest } from "@phi-ai/athena-plugin-sdk/image-generation";
import type { SdkContext } from "../../../shared/ai-sdk/provider";
import { bearer } from "../../../shared/bearer";

export function imageSettings(request: ImageRequest) {
  const side = { "0.5K": 512, "1K": 1024, "2K": 2048, "4K": 4096 }[request.imageSize ?? "1K"];
  const [width, height, ...extra] = (request.aspectRatio ?? "1:1").split(":").map(Number);
  if (
    !side ||
    extra.length > 0 ||
    !width ||
    !height ||
    width < 0 ||
    height < 0 ||
    !Number.isFinite(width + height)
  )
    throw new ConvertError("invalid_request", "Invalid image aspect ratio.");
  const scale = side / Math.max(width, height);
  return {
    options: {
      siliconflow: {
        image_size: `${Math.max(1, Math.round(width * scale))}x${Math.max(1, Math.round(height * scale))}`,
      },
    },
    downgraded: (["quality", "background", "outputFormat"] as const).filter(
      (field) => request[field] !== undefined,
    ),
  };
}

export function siliconFlowImage(modelId: string, context: SdkContext): ImageModelV4 {
  return {
    specificationVersion: "v4",
    provider: "siliconflow.image",
    modelId,
    maxImagesPerCall: 1,
    supportsFileInputs: false,
    supportsMaskInputs: false,
    async doGenerate({ prompt, files, mask, providerOptions, headers, abortSignal }) {
      if (files?.length || mask)
        throw new ConvertError(
          "unsupported_provider_capability",
          "SiliconFlow image generation does not accept input pictures.",
        );
      const url = context.baseUrl + "/images/generations";
      const body = {
        model: modelId,
        prompt,
        image_size: providerOptions.siliconflow?.image_size,
      };
      const response = await context.fetch(bearer)(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: abortSignal,
      });
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        responseHeaders[name] = value;
      });
      const text = await response.text();
      let result;
      try {
        result = JSON.parse(text);
      } catch {
        result = undefined;
      }
      if (
        !response.ok ||
        !Array.isArray(result?.images) ||
        result.images.length === 0 ||
        !result.images.every((image: { url?: unknown } | null) => typeof image?.url === "string")
      ) {
        throw new APICallError({
          message: "SiliconFlow image request failed",
          url,
          requestBodyValues: body,
          statusCode: response.status,
          responseBody: text,
          responseHeaders: responseHeaders,
        });
      }
      return {
        images: result.images.map((image: { url: string }) => image.url),
        warnings: [],
        response: {
          timestamp: new Date(),
          modelId,
          headers: responseHeaders,
        },
      };
    },
  };
}
