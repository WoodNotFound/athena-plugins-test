/** The request as it went to the vendor; there once it was sent. */
export interface ImageGenerationContext {
  sent: { path: string; body: unknown };
  model: string;
  providerId: string;
}

export class ImageHttpError extends Error {
  declare readonly sent?: ImageGenerationContext["sent"];
  declare readonly model?: string;
  declare readonly providerId?: string;
  readonly retryable = false;

  constructor(
    readonly status: number,
    readonly bodyText: string,
    readonly headers: Headers,
  ) {
    super(`Image request failed with HTTP ${status}`);
    this.name = "ImageHttpError";
  }
}

export class ImageResponseError extends Error {
  declare readonly sent?: ImageGenerationContext["sent"];
  declare readonly model?: string;
  declare readonly providerId?: string;
  readonly retryable = false;

  constructor(
    readonly code:
      | "invalid_json"
      | "missing_images"
      | "missing_image_url"
      | "invalid_data_url"
      | "invalid_image",
  ) {
    super(code);
    this.name = "ImageResponseError";
  }
}

export class ImageTranslateError extends Error {
  readonly retryable = false;

  constructor(readonly code: "model_cannot_use_references") {
    super(code);
    this.name = "ImageTranslateError";
  }
}
