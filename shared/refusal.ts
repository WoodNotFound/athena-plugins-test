import { withoutKeys } from "@phi-ai/athena-plugin-sdk/mask-secrets";

/** Longer words of a vendor tell nobody more. */
const MAX_WORDS = 4096;
const MAX_BODY_BYTES = 256 * 1024;
/** Statuses whose answer may have no body at all. */
const BODILESS = [204, 205, 304];

/**
 * A vendor's error body without what may be a part of the key. The host takes
 * the whole key out of every answer, but a vendor may repeat it shortened, and
 * these words are shown and logged. A body with nothing to hide stays as it is.
 */
export function refusalText(body: string): string {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return clean(body);
  }
  let changed = false;
  const cleaned = JSON.stringify(json, (_name, value: unknown) => {
    if (typeof value !== "string") return value;
    const safe = clean(value);
    changed ||= safe !== value;
    return safe;
  });
  return changed ? cleaned : body;
}

const clean = (text: string) => withoutKeys(text.slice(0, MAX_WORDS));

/**
 * The body up to the limit, or up to where it broke off: what the refusal is
 * for is in the status and the headers, which are there already.
 */
async function startOf(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  try {
    while (reader && size < MAX_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await reader?.cancel();
  } catch {
    // The rest does not come.
  }
  return new TextDecoder().decode(Buffer.concat(chunks, size));
}

/** The answer to hand on: a success as it is, a refusal without keys. */
export async function handedOn(response: Response): Promise<Response> {
  if (response.ok) return response;
  const headers = new Headers(response.headers);
  // The body is no longer as it was sent.
  headers.delete("content-encoding");
  headers.delete("content-length");
  const text = BODILESS.includes(response.status) ? null : refusalText(await startOf(response));
  return new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
