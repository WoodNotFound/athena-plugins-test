import type { SharedV4Warning } from "@ai-sdk/provider";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";

import { headersOf } from "./request";
import { nameOf, type VendorCall } from "./responses";

/** What every media model is asked with. */
export const sentWith = (call: VendorCall) => ({
  abortSignal: call.signal,
  headers: headersOf(call.headers),
});

/** The request is answered: nothing more is wanted from the vendor. */
export function answered(
  call: VendorCall,
  warnings: readonly SharedV4Warning[],
  downgraded: readonly string[] = [],
): void {
  call.end();
  call.report(200, [...downgraded, ...warnings.map(nameOf)]);
}

export function invalid(message: string): never {
  throw new ConvertError("invalid_request", message);
}

export function fieldsOf(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body))
    invalid("the request must be an object");
  return body as Record<string, unknown>;
}

/** The SDK gives bytes, or the same in base64. */
export const bytesOf = (data: string | Uint8Array): Buffer<ArrayBuffer> =>
  typeof data === "string"
    ? Buffer.from(data.replace(/^data:[^,]*,/, ""), "base64")
    : Buffer.from(data);
