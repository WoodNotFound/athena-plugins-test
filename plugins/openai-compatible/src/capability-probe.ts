import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { CATEGORY_NEEDS } from "@phi-ai/athena-plugin-sdk/model-needs";
import { record } from "../../../shared/record";
import { chatAsResponses } from "./chat";
import {
  baseOf,
  catalogData,
  endpoint,
  jsonPost,
  storedModels,
  type Connections,
} from "./connections";
import {
  configuredFormat,
  endpointMissing,
  ollamaVersion,
  verdict,
  type Send,
  type Verdict,
} from "./format-probe";
import { discover } from "./model-catalog";

const redSquare =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==";

async function toolSupport(response: Response): Promise<boolean | undefined> {
  if (response.ok) {
    const result = record(await response.json());
    if (result.error) return undefined;
    if (
      Array.isArray(result.output) &&
      result.output.some((entry) => entry?.type === "function_call" && entry.name === "check")
    )
      return true;
    if (result.status !== undefined && result.status !== "completed") return undefined;
    if (Array.isArray(result.output) || typeof result.output_text === "string") return false;
    return undefined;
  }
  if (
    response.status < 400 ||
    response.status >= 500 ||
    response.status === 408 ||
    response.status === 429
  ) {
    await response.body?.cancel();
    return undefined;
  }
  const result = record(await response.json());
  const error = record(result.error);
  const code = error.code;
  const message = error.message;
  // Some servers support tools but reject forcing a particular tool.
  if (
    error.param === "tool_choice" ||
    (typeof message === "string" && /\btool[_ ]choice\b|\bforced\b/i.test(message))
  )
    return undefined;
  if (
    code === "tools_not_supported" ||
    code === "unsupported_tools" ||
    code === "tool_calling_not_supported" ||
    code === "function_calling_not_supported" ||
    (typeof message === "string" &&
      /\b(?:tools|tool calling|function calling) (?:is |are )?not supported\b|\b(?:does not|do not|doesn't|don't) support (?:tools|tool calling|function calling)\b/i.test(
        message,
      ))
  )
    return false;
  return undefined;
}

function validEmbedding(value: unknown): boolean {
  if (Array.isArray(value))
    return (
      value.length === 1024 &&
      value.every((item) => typeof item === "number" && Number.isFinite(item))
    );
  if (typeof value !== "string" || value.length !== 5464) return false;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 4096 || bytes.toString("base64") !== value) return false;
  for (let offset = 0; offset < bytes.length; offset += 4)
    if (!Number.isFinite(bytes.readFloatLE(offset))) return false;
  return true;
}

/** Whether every vector has the 1024 numbers Athena keeps. */
export function validEmbeddings(payload: unknown): boolean {
  const data = record(payload).data;
  return (
    Array.isArray(data) && data.length > 0 && data.every((item) => validEmbedding(item?.embedding))
  );
}

function probeBody(model: string) {
  return {
    model,
    input: "Reply with OK.",
    max_output_tokens: 16,
    stream: false,
  };
}

function responseText(payload: unknown): string {
  const raw = record(payload);
  if (Array.isArray(raw.choices)) return String(raw.choices[0]?.message?.content ?? "");
  if (typeof raw.output_text === "string") return raw.output_text;
  if (Array.isArray(raw.output))
    return raw.output
      .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
      .map((part) => part?.text ?? "")
      .join(" ");
  return "";
}

/** Which of the two APIs the server has, asked with one short request. */
export async function probeFormat(send: Send, base: URL, model: string): Promise<Verdict> {
  const version = await ollamaVersion(send, base);
  if (version?.old) return verdict(model, "chat", true);
  try {
    const response = await send(
      endpoint(base, "/responses"),
      jsonPost(probeBody(model), AbortSignal.timeout(4_000)),
    );
    const missing = await endpointMissing(response);
    await response.body?.cancel();
    return verdict(
      model,
      missing ? "chat" : response.ok ? "responses" : "unknown",
      Boolean(version),
    );
  } catch {
    return verdict(model, "unknown", Boolean(version));
  }
}

export async function probeImagesEndpoint(send: Send, base: URL): Promise<boolean> {
  try {
    const response = await send(
      endpoint(base, "/images/generations"),
      jsonPost({}, AbortSignal.timeout(2_000)),
    );
    await response.body?.cancel().catch(() => undefined);
    return response.status !== 404 && response.status !== 405;
  } catch {
    // An unreachable endpoint may still support images.
    return true;
  }
}

/** Tries a model for a category, and keeps what the answers show it can do. */
export function createModelTest(
  api: AthenaPluginApi,
  connections: Connections,
): NonNullable<PluginProvider["test"]> {
  return async (account, category, model, instanceId) => {
    const started = Date.now();
    try {
      const instance = await connections.find(account, instanceId);
      const send = connections.sendFor(account, instance);
      const base = baseOf(instance.settings);
      instance.data = catalogData(base, instance.data);
      const signal = AbortSignal.timeout(8_000);
      let response: Response;
      if (category === "embedding") {
        response = await send(
          endpoint(base, "/embeddings"),
          jsonPost({ model, input: "test", dimensions: 1024 }, signal),
        );
        const result = response.ok ? await response.json().catch(() => null) : null;
        const ok = validEmbeddings(result);
        if (!response.ok) await response.body?.cancel();
        const models = new Map(storedModels(instance.data).map((item) => [item.id, item]));
        const item = models.get(model) ?? {
          id: model,
          capabilities: {},
          manual: true,
        };
        const { embeddingDimensions: _, ...capabilities } = item.capabilities;
        models.set(model, {
          ...item,
          capabilities: {
            ...capabilities,
            ...(ok && { embeddingDimensions: 1024 }),
          },
        });
        await connections.persist(account, instance, {
          ...instance.data,
          models: [...models.values()],
        });
        return {
          ok,
          ms: Date.now() - started,
          detail: ok
            ? "1024-dimensional embedding verified"
            : "1024-dimensional embedding unavailable",
        };
      }
      if (
        category === "decision" ||
        category === "listen" ||
        category === "voice" ||
        category === "image"
      )
        return {
          ok: false,
          ms: Date.now() - started,
          detail: "Unsupported request kind",
        };
      if (instance.data.validated === false) {
        const discovered = await discover(send, base, instance.data);
        await connections.persist(account, instance, {
          ...instance.data,
          ...discovered,
        });
      }
      const configured = configuredFormat(instance.settings);
      let probed = connections.cachedVerdict(account, instance, model);
      if (!configured && !probed) {
        probed = await probeFormat(send, base, model);
        connections.remember(account, instance, probed);
      }
      const format = configured ?? probed?.format;
      if (!format || format === "unknown")
        return {
          ok: false,
          ms: Date.now() - started,
          detail: "Format probe failed",
        };
      const sendResponses = (body: Record<string, unknown>, probeSignal = signal) =>
        format === "responses"
          ? send(endpoint(base, "/responses"), jsonPost(body, probeSignal))
          : chatAsResponses(
              api,
              account,
              instance,
              { model, body, signal: probeSignal },
              probed?.ollama,
            );
      response = await sendResponses(probeBody(model));
      await response.body?.cancel();
      if (!response.ok)
        return {
          ok: false,
          ms: Date.now() - started,
          detail: `HTTP ${response.status}`,
        };
      const models = new Map(storedModels(instance.data).map((item) => [item.id, item]));
      const item = models.get(model) ?? {
        id: model,
        capabilities: {},
        manual: true,
      };
      const capabilities = { ...item.capabilities };
      if (
        category === "vision" ||
        category === "thinking" ||
        category === "instant" ||
        category === "memory"
      ) {
        try {
          const vision = await sendResponses({
            ...probeBody(model),
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "input_text",
                    text: "Name the color of this square in one word.",
                  },
                  { type: "input_image", image_url: redSquare },
                ],
              },
            ],
          });
          capabilities.vision =
            vision.ok && /\bred\b/i.test(responseText(await vision.json().catch(() => null)));
          if (!vision.ok) await vision.body?.cancel();
        } catch {
          capabilities.vision = false;
        }
      }
      if (capabilities.tools === undefined) {
        try {
          const toolSignal = AbortSignal.timeout(8_000);
          const tool = await sendResponses(
            {
              ...probeBody(model),
              input: "Call the check tool.",
              tools: [
                {
                  type: "function",
                  name: "check",
                  description: "Check tool support",
                  parameters: {
                    type: "object",
                    properties: {},
                    additionalProperties: false,
                  },
                },
              ],
              tool_choice: { type: "function", name: "check" },
            },
            toolSignal,
          );
          const observed = await toolSupport(tool);
          toolSignal.throwIfAborted();
          if (observed !== undefined) capabilities.tools = observed;
        } catch {
          // A transport or decoding failure gives no capability evidence.
        }
        if (capabilities.tools === false) capabilities.appendOnlyTools = false;
      }
      models.set(model, { ...item, capabilities });
      await connections.persist(account, instance, {
        ...instance.data,
        models: [...models.values()],
      });
      const lacksTools = CATEGORY_NEEDS[category].includes("tools") && capabilities.tools === false;
      const ok = !lacksTools && (category !== "vision" || capabilities.vision === true);
      return {
        ok,
        ms: Date.now() - started,
        detail: ok
          ? "Connection verified"
          : lacksTools
            ? "model_lacks_tools"
            : "Vision unavailable",
      };
    } catch {
      return {
        ok: false,
        ms: Date.now() - started,
        detail: "Connection test failed",
      };
    }
  };
}
