import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { record } from "./record";

/** The vendor's own sentence, nested or at the top level. */
function vendorMessage(body: string): string | undefined {
  try {
    const root = record(JSON.parse(body));
    const message =
      typeof root.error === "string"
        ? root.error
        : (record(root.error).message ??
          record(root.detail).message ??
          root.detail ??
          root.message);
    return typeof message === "string" ? message : undefined;
  } catch {
    return undefined;
  }
}

/** Why there was no answer. What the host itself refused is thrown on as it is. */
function noAnswer(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const { name, message } = error;
  if (name === "TimeoutError" || name === "AbortError")
    return new PluginSettingsError("vendor_unavailable");
  if (message === "address_unavailable") return new PluginSettingsError("address_unreachable");
  // A key with characters no request can carry is not one of the vendor's.
  if (message === "invalid_secret") return new PluginSettingsError("key_rejected");
  if (message.startsWith("redirect_forbidden:")) return new PluginSettingsError("vendor_refused");
  if (message === "fetch failed") {
    const code = record(error.cause).code;
    return new PluginSettingsError(
      code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT"
        ? "vendor_unavailable"
        : "address_unreachable",
    );
  }
  return error;
}

/**
 * Throws PluginSettingsError unless the vendor accepted the credential. 2xx and
 * 429 count as accepted. Make sure first that `send` fails with a wrong key:
 * some vendors let anyone read their list of models.
 *
 * The error's `detail` is what the vendor said, as it came. A plugin does not
 * know its key, so the host takes the key out and shortens the text.
 */
export async function checkKey(
  send: () => Promise<Response>,
  options: {
    /** For a probe whose good answer is an error, such as 400 for an empty body. */
    accepts?(status: number, body: string): boolean;
    /** For a vendor that answers a bad key with something other than 401 or 403. */
    rejects?(status: number, body: string): boolean;
  } = {},
): Promise<void> {
  const response = await send().catch((error: unknown) => {
    throw noAnswer(error);
  });
  const { status } = response;
  const body = await response.text().catch(() => {
    throw new PluginSettingsError("vendor_unavailable");
  });
  const refused = (code: PluginSettingsError["code"]) =>
    new PluginSettingsError(code, vendorMessage(body));
  if (options.rejects?.(status, body)) throw refused("key_rejected");
  if (options.accepts?.(status, body)) return;
  if (status === 401 || status === 403) throw refused("key_rejected");
  if ((status >= 200 && status < 300) || status === 429) return;
  throw refused(status >= 500 ? "vendor_unavailable" : "vendor_refused");
}
