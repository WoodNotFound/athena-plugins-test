import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";
import type { RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";

import { refusal } from "./errors";
import type { VendorLink } from "./fetch";
import type { VendorCall } from "./responses";

/**
 * Answers one request with a vendor: ends what is left of it, turns a refusal
 * into a response, and says in the log what went wrong or was left out.
 */
export async function answerCall(
  log: AthenaPluginApi["log"],
  provider: string,
  call: {
    kind: RequestKind;
    model: string;
    body: unknown;
    headers: Headers;
    signal: AbortSignal;
  },
  linkFor: (signal: AbortSignal) => VendorLink | Promise<VendorLink>,
  answer: (call: VendorCall) => Promise<Response>,
): Promise<Response> {
  const { kind, model, body, headers, signal: given } = call;
  given.throwIfAborted();
  const ended = new AbortController();
  const signal = AbortSignal.any([given, ended.signal]);
  const link = await linkFor(signal);
  const report: VendorCall["report"] = (status, downgraded) => {
    const failed = status >= 400;
    if (!failed && downgraded.length === 0) return;
    log[failed ? "warn" : "debug"]("[athena-plugins] a model request", {
      provider,
      kind,
      model,
      status,
      downgraded: [...new Set(downgraded)],
    });
  };
  const end = () => ended.abort();
  try {
    const response = await answer({
      model,
      body,
      headers,
      signal,
      end,
      link,
      log: (message, details) => log.debug(message, { provider, ...details }),
      report,
    });
    given.throwIfAborted();
    return response;
  } catch (error) {
    end();
    given.throwIfAborted();
    const response =
      error instanceof ConvertError
        ? Response.json({ error: { code: error.code, message: error.message } }, { status: 422 })
        : await refusal(error, link);
    report(response.status, []);
    return response;
  }
}
