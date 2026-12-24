import type { ImageBytes } from "./types";

const EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
} as const;

export async function imageEditForm(
  body: unknown,
): Promise<{ body: Uint8Array; contentType: string }> {
  const edit = body as {
    model: string;
    prompt: string;
    images: ImageBytes[];
    size?: string;
    quality?: string;
    background?: string;
    output_format?: string;
    n?: number;
  };
  const form = new FormData();
  form.set("model", edit.model);
  form.set("prompt", edit.prompt);
  for (const [index, image] of edit.images.entries()) {
    form.append(
      "image[]",
      new Blob([Buffer.from(image.base64, "base64")], { type: image.mimeType }),
      `image-${index}.${EXTENSIONS[image.mimeType]}`,
    );
  }
  for (const field of ["size", "quality", "background", "output_format", "n"] as const) {
    const value = edit[field];
    if (value !== undefined) form.set(field, String(value));
  }
  // Response serializes the form in memory, including its generated boundary.
  // The resulting bytes can be sent through any fetch implementation.
  const encoded = new Response(form);
  return {
    body: new Uint8Array(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("content-type")!,
  };
}
