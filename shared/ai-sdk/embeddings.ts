import type { EmbeddingModelV4, SharedV4ProviderOptions } from "@ai-sdk/provider";

import type { SdkContext } from "./fetch";
import { answered, fieldsOf, invalid, sentWith } from "./media";
import type { VendorCall } from "./responses";

export interface EmbeddingOptions {
  model(id: string, context: SdkContext): EmbeddingModelV4;
  /** How this SDK asks for 1024 numbers, such as { google: { outputDimensionality: 1024 } }. */
  size: SharedV4ProviderOptions;
  /** For an SDK with a common dimensions field. */
  dimensions?: number;
}

/** Vectors go back as they come: one of another size is for the caller to refuse. */
export async function answerEmbeddings(
  call: VendorCall,
  options: EmbeddingOptions,
): Promise<Response> {
  const { input } = fieldsOf(call.body);
  const values = typeof input === "string" ? [input] : input;
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    !values.every((value) => typeof value === "string")
  )
    invalid("input must be a text or a list of texts");

  const model = options.model(call.model, call.link.context);
  const size = (await model.maxEmbeddingsPerCall) ?? values.length;
  const data: { object: "embedding"; index: number; embedding: number[] }[] = [];
  const warnings = [];
  let tokens = 0;
  for (let start = 0; start < values.length; start += size) {
    const batch = values.slice(start, start + size);
    const result = await model.doEmbed({
      ...sentWith(call),
      values: batch,
      ...(options.dimensions !== undefined && {
        dimensions: options.dimensions,
      }),
      providerOptions: options.size,
    });
    // One short would put every later vector beside another text.
    if (result.embeddings.length !== batch.length) throw new Error("embedding_count_mismatch");
    const raw = result.response?.body as { data?: { index?: number }[] } | undefined;
    const entries = raw?.data;
    let embeddings = result.embeddings;
    if (
      Array.isArray(entries) &&
      // Some with and some without a place is no order at all.
      entries.some((entry) => entry?.index !== undefined)
    ) {
      if (entries.length !== batch.length) throw new Error("embedding_count_mismatch");
      const indexes = entries.map((entry) => entry?.index as number);
      if (
        new Set(indexes).size !== batch.length ||
        indexes.some((index) => !Number.isInteger(index) || index < 0 || index >= batch.length)
      )
        throw new Error("embedding_index_mismatch");
      embeddings = [];
      for (const [arrival, index] of indexes.entries())
        embeddings[index] = result.embeddings[arrival]!;
    }
    for (const embedding of embeddings)
      data.push({ object: "embedding", index: data.length, embedding });
    warnings.push(...result.warnings);
    tokens += result.usage?.tokens ?? 0;
  }
  answered(call, warnings);
  return Response.json({
    object: "list",
    model: call.model,
    data,
    ...(tokens > 0 && {
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    }),
  });
}
