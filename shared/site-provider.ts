import type { SdkContext } from "./ai-sdk/provider";
import { bearer } from "./bearer";
import { record } from "./record";

export async function modelList(
  response: Promise<Response>,
  field = "data",
): Promise<{
  body: Record<string, unknown>;
  entries: Record<string, unknown>[];
}> {
  const result = await response;
  if (!result.ok) throw new Error(`models_http_${result.status}`);
  const body = record(await result.json().catch(() => undefined));
  const entries = body[field];
  if (!Array.isArray(entries)) throw new Error("invalid_model_list");
  return { body, entries: entries.map(record) };
}

/** A list of OpenAI-style model ids. The public catalogues supply the facts. */
export async function modelIds(context: SdkContext, url: string): Promise<string[]> {
  const { entries } = await modelList(context.fetch(bearer)(url));
  return entries.flatMap(({ id }) => (typeof id === "string" && id.length > 0 ? [id] : []));
}

/** Even a same-origin download must carry no credential. */
export const imageFetch =
  (context: SdkContext): typeof fetch =>
  async (input, init) => {
    if (typeof input !== "string" && !(input instanceof URL))
      throw new Error("unsupported_request");
    if ((init?.method ?? "GET").toUpperCase() !== "GET") return context.fetch(bearer)(input, init);
    const { bytes, contentType } = await context.download(String(input));
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": contentType },
    });
  };
