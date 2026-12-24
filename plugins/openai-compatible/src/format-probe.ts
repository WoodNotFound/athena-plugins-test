import type { PluginFetchInit } from "@phi-ai/athena-plugin-sdk/athena-plugin";

export type Format = "responses" | "chat";
export type Verdict = {
  model: string;
  format: Format | "unknown";
  expiresAt: number;
  ollama?: boolean;
};
export type Send = (path: string, init?: PluginFetchInit) => Promise<Response>;

export const verdictLifetime = 5 * 60_000;

export function configuredFormat(settings: Record<string, unknown>): Format | undefined {
  return settings.format === "responses" || settings.format === "chat"
    ? settings.format
    : undefined;
}

export function verdict(model: string, format: Verdict["format"], ollama = false): Verdict {
  return {
    model,
    format,
    expiresAt: Date.now() + verdictLifetime,
    ...(ollama && { ollama }),
  };
}

export function readVerdicts(data: Record<string, unknown>): Verdict[] {
  return Array.isArray(data.verdicts)
    ? data.verdicts.filter(
        (item): item is Verdict =>
          !!item &&
          typeof item.model === "string" &&
          (item.format === "responses" || item.format === "chat" || item.format === "unknown") &&
          typeof item.expiresAt === "number",
      )
    : [];
}

export async function endpointMissing(response: Response): Promise<boolean> {
  if (
    response.ok ||
    response.status === 401 ||
    response.status === 403 ||
    response.status === 429 ||
    response.status >= 500
  )
    return false;
  const reader = response.clone().body?.getReader();
  const buffer = new Uint8Array(64 * 1024);
  let length = 0;
  if (reader) {
    try {
      while (length < buffer.length) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, buffer.length - length);
        buffer.set(chunk, length);
        length += chunk.length;
      }
    } finally {
      // The original response may still be returned to the caller.
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  const text = new TextDecoder().decode(buffer.subarray(0, length));
  let code = "";
  let message = text;
  try {
    const error = JSON.parse(text).error;
    code = typeof error?.code === "string" ? error.code : "";
    message =
      typeof error === "string" ? error : typeof error?.message === "string" ? error.message : text;
    if (/model/i.test(code)) return false;
  } catch {
    // Some compatible servers return a plain-text HTTP error.
  }
  if (!message.trimStart().startsWith("<") && /\bmodel\b/i.test(message)) return false;
  return (
    response.status === 404 ||
    response.status === 405 ||
    /^(endpoint not found|method not allowed|interface not found)$/i.test(message.trim())
  );
}

export async function ollamaVersion(
  send: Send,
  base: URL,
  signal?: AbortSignal,
): Promise<{ old: boolean } | undefined> {
  // The version endpoint is outside the OpenAI API's /v1 prefix.
  const path = base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") + "/api/version";
  try {
    const response = await send(path, {
      signal: AbortSignal.any([AbortSignal.timeout(2_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const data = await response.json();
    const match =
      typeof data?.version === "string" &&
      /^v?(\d+)\.(\d+)\.(\d+)(?:-.*)?$/.exec(data.version.trim());
    if (!match) return undefined;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    return { old: major === 0 && (minor < 13 || (minor === 13 && patch < 3)) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
}
