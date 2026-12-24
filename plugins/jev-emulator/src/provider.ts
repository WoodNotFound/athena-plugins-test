import type {
  AthenaPluginApi,
  PluginProvider,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  parseDecisionResponse,
  type DecisionRequest,
} from "@phi-ai/athena-plugin-sdk/decisions-wire";
import { isRecord } from "../../../shared/record";
import { imageSizeFromAssets, type BoxConvention, type ImageSize } from "./box";
import { buildEmulatorRequest, defaultBoxConventionForModel } from "./prompt";
import { validateAnswers } from "./validate";

export const JEV_EMULATOR_PROVIDER_ID = "ai.phi.jev-emulator/jev-emulator";

type JevEmulatorErrorCode =
  | "base_not_configured"
  | "base_self_reference"
  | "base_cannot_see_images";

export class JevEmulatorError extends Error {
  readonly name = "JevEmulatorError";

  constructor(readonly code: JevEmulatorErrorCode) {
    super(code);
  }
}

function choiceOf(settings: Record<string, unknown>): {
  providerId: string;
  instanceId?: string;
  model: string;
} {
  const base = settings.base;
  if (!isRecord(base) || typeof base.providerId !== "string" || typeof base.model !== "string")
    throw new JevEmulatorError("base_not_configured");
  return {
    providerId: base.providerId,
    ...(typeof base.instanceId === "string" ? { instanceId: base.instanceId } : {}),
    model: base.model,
  };
}

async function responseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function textFromResponse(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.output_text === "string") return raw.output_text;
  if (Array.isArray(raw.output)) {
    for (const item of raw.output) {
      if (!isRecord(item) || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (isRecord(part) && typeof part.text === "string") return part.text;
      }
    }
  }
  if (Array.isArray(raw.choices)) {
    const first = raw.choices[0];
    if (isRecord(first) && isRecord(first.message)) {
      const content = first.message.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        for (const part of content) {
          if (isRecord(part) && typeof part.text === "string") return part.text;
        }
      }
    }
  }
  return undefined;
}

function parseStructuredAnswers(raw: unknown): {
  answers: Record<string, unknown>;
  reason?: string;
} {
  if (isRecord(raw) && isRecord(raw.answers)) return { answers: raw.answers };
  const text = textFromResponse(raw)?.trim();
  if (!text) return { answers: {}, reason: "missing_structured_output" };
  const unfenced = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(unfenced) as unknown;
    if (isRecord(parsed) && isRecord(parsed.answers)) return { answers: parsed.answers };
    const nested = textFromResponse(parsed);
    if (nested && nested !== text) return parseStructuredAnswers({ output_text: nested });
    return { answers: {}, reason: "missing_answers" };
  } catch {
    return { answers: {}, reason: "invalid_json" };
  }
}

function conventionOf(settings: Record<string, unknown>, model: string): BoxConvention {
  return settings.boxConvention === "px" || settings.boxConvention === "n1000"
    ? settings.boxConvention
    : defaultBoxConventionForModel(model);
}

function statePathValue(state: unknown, path: string): unknown {
  let value = state;
  for (const segment of path.split(".")) {
    if (!isRecord(value) || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function imageNameForQuestion(
  question: Record<string, unknown>,
  state: unknown,
  assets: Record<string, unknown>,
): string | undefined {
  const instructions = JSON.stringify(question.instructions ?? "");
  const field = /`([^`]+)`/.exec(instructions)?.[1];
  if (field) {
    const value = statePathValue(state, field);
    if (typeof value === "string" && Object.hasOwn(assets, value)) return value;
  }
  const names = Object.keys(assets);
  return names.length === 1 ? names[0] : undefined;
}

function imageSizeForQuestion(
  question: Record<string, unknown>,
  state: unknown,
  assets: Record<string, unknown> | undefined,
): ImageSize | undefined {
  if (!assets) return undefined;
  const name = imageNameForQuestion(question, state, assets);
  if (name === undefined && Object.keys(assets).length !== 1) return undefined;
  return imageSizeFromAssets(assets, name);
}

function needsVision(request: DecisionRequest): boolean {
  const hasAssets = isRecord(request.assets) && Object.keys(request.assets).length > 0;
  const hasBox = Object.values(request.questions).some(
    (question) => isRecord(question) && question.type === "box",
  );
  return hasAssets || hasBox;
}

function isImageCapabilityError(error: unknown): boolean {
  return (
    (isRecord(error) && error.code === "model_cannot_see_images") ||
    (error instanceof Error &&
      (error.message === "model_cannot_see_images" ||
        /model[_ ]cannot[_ ]see[_ ]images/i.test(error.message)))
  );
}

function metadataOf(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const metadata: Record<string, unknown> = {};
  for (const key of ["model", "id", "provider", "usage"]) {
    if (Object.hasOwn(raw, key)) metadata[key] = raw[key];
  }
  return metadata;
}

export function createJevEmulatorProvider(api: AthenaPluginApi): PluginProvider {
  return {
    id: "jev-emulator",
    supports: ["decisions"],
    staticModels: true,
    async listModels() {
      return [
        {
          id: "jev-emulator",
          capabilities: {
            vision: true,
            box: true,
            tools: false,
            appendOnlyTools: false,
            reasoningEfforts: [],
            formats: [],
          },
        },
      ];
    },
    async recommend() {
      return { decision: "jev-emulator" };
    },
    async call(call: PluginProviderCall): Promise<Response> {
      if (call.kind !== "decisions") throw new Error("Unsupported Jev emulator request kind");
      if (!isRecord(call.body) || !isRecord(call.body.questions))
        throw new Error("invalid_request");
      const request = call.body as unknown as DecisionRequest;
      const settings = await call.account.settings.get();
      const base = choiceOf(settings);
      if (
        base.providerId === JEV_EMULATOR_PROVIDER_ID ||
        base.providerId.startsWith("ai.phi.jev-emulator/")
      )
        throw new JevEmulatorError("base_self_reference");
      const visionRequired = needsVision(request);
      if (
        visionRequired &&
        (!isRecord(request.assets) || Object.keys(request.assets).length === 0)
      ) {
        throw new JevEmulatorError("base_cannot_see_images");
      }
      const convention = conventionOf(settings, base.model);
      let response: Response;
      try {
        response = await api.providers.dispatch(
          base,
          {
            kind: "responses",
            category: "decision",
            model: base.model,
            body: buildEmulatorRequest({ ...request, model: base.model }, convention),
            headers: new Headers({ "content-type": "application/json" }),
            signal: call.signal,
          },
          call.account,
        );
      } catch (error) {
        if (visionRequired && isImageCapabilityError(error))
          throw new JevEmulatorError("base_cannot_see_images");
        throw error;
      }
      if (!response.ok) return response;
      const raw = await responseJson(response);
      const parsedOutput = parseStructuredAnswers(raw);
      const validated = validateAnswers(request.questions, parsedOutput.answers, {
        boxConvention: convention,
        imageSizeForQuestion: (key, question) =>
          imageSizeForQuestion(
            question,
            request.state,
            request.assets as Record<string, unknown> | undefined,
          ),
      });
      if (Object.keys(validated.answers).length === 0) {
        api.log?.warn("Jev emulator produced no valid answers", {
          model: base.model,
          reason: parsedOutput.reason ?? "all_answers_invalid",
        });
      }
      const parsed = parseDecisionResponse({ answers: validated.answers }, request.questions);
      const answers = Object.fromEntries(
        Object.entries(parsed.answers).map(([key, answer]) => [
          key,
          isRecord(answer) ? { ...answer, source: "emulated" } : answer,
        ]),
      );
      return Response.json({
        ...metadataOf(raw),
        answers,
      });
    },
  };
}
