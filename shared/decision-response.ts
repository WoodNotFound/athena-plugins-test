import type {
  DecisionRequest,
  DecisionWireError,
  DecisionWireParseError,
} from "@phi-ai/athena-plugin-sdk/decisions-wire";
import { isRecord } from "./record";
import { refusalText } from "./refusal";

export class DecisionRequestError extends Error {
  readonly code = "invalid_request";

  constructor(message = "Decisions require a request with a questions map") {
    super(message);
    this.name = "DecisionRequestError";
  }
}

export function isDecisionRequest(value: unknown): value is DecisionRequest {
  return isRecord(value) && isRecord(value.questions);
}

export async function readDecisionErrorBody(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(64 * 1024);
  if (!response.body) return bytes.subarray(0, 0);
  const reader = response.body.getReader();
  let length = 0;
  try {
    while (length < bytes.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, bytes.length - length);
      bytes.set(chunk, length);
      length += chunk.length;
    }
    return bytes.subarray(0, length);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface DecisionResponseApi {
  decisionErrorFromResponse(status: number, body: string, headers: Headers): DecisionWireError;
  parseDecisionResponse(
    raw: unknown,
    questions?: Record<string, unknown>,
  ): { answers: Record<string, unknown> };
  DecisionWireParseError: typeof DecisionWireParseError;
}

export async function mapDecisionResponse(
  response: Response,
  questions: Record<string, unknown>,
  wire: DecisionResponseApi,
): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  const options = {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
  if (!response.ok) {
    const bytes = await readDecisionErrorBody(response);
    const body = new TextDecoder().decode(bytes);
    if (response.status !== 400 && response.status !== 422)
      return new Response(refusalText(body), options);
    headers.set("content-type", "application/json");
    return Response.json(
      wire.decisionErrorFromResponse(response.status, body, response.headers),
      options,
    );
  }
  if (!response.body) return response;
  const text = await response.text();
  try {
    const raw = JSON.parse(text);
    const result = wire.parseDecisionResponse(raw, questions);
    headers.set("content-type", "application/json");
    return Response.json({ ...raw, answers: result.answers }, options);
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof wire.DecisionWireParseError))
      throw error;
    return new Response(text, options);
  }
}
