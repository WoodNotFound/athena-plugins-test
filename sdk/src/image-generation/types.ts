export type ImageApi = "images" | "chat" | "responses-tool" | "native";
export type ImageReferences = "edits" | "input-references" | "none";

export interface ImageBytes {
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  base64: string;
}

export interface ImageRequest {
  prompt: string;
  references?: ImageBytes[];
  aspectRatio?: string;
  imageSize?: "0.5K" | "1K" | "2K" | "4K";
  quality?: string;
  background?: string;
  outputFormat?: "png" | "jpeg" | "webp";
  n?: number;
}

export interface ImageResult {
  images: ImageBytes[];
  text?: string;
  revisedPrompt?: string;
  usage?: unknown;
  cost?: number;
}

export const IMAGE_ROUTING_OPTIONS = ["imageApi", "imageReferences"] as const;
