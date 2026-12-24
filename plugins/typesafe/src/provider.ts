import {
  buildDecisionRequest,
  decisionErrorFromResponse,
  DecisionWireParseError,
  parseDecisionResponse,
  type DecisionRequest,
} from "@phi-ai/athena-plugin-sdk/decisions-wire";
import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { modelIds, stableModel } from "./data/models";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import {
  DecisionRequestError,
  isDecisionRequest,
  mapDecisionResponse,
} from "../../../shared/decision-response";

const endpoint = "https://api.typesafe.ai/v1/systemone";

export function createTypeSafeJevProvider(api: AthenaPluginApi): PluginProvider {
  return {
    id: "typesafe-jev",
    supports: ["decisions"],
    staticModels: true,
    async listModels() {
      return modelIds.map((id) => ({
        id,
        capabilities: {
          vision: true,
          box: true,
          tools: false,
          appendOnlyTools: false,
          reasoningEfforts: [],
          formats: [],
        },
      }));
    },
    async recommend() {
      return { decision: stableModel };
    },
    // With a wrong key it answers 401; with a good one the empty question is invalid.
    validateSettings: ({ fetch }, account) =>
      checkKey(
        () =>
          fetch(endpoint, {
            account,
            secret: bearer,
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        {
          accepts: (status) => status >= 400 && status < 500 && status !== 401 && status !== 403,
        },
      ),
    async call(call) {
      if (call.kind !== "decisions") throw new Error("Unsupported TypeSafe request kind");
      if (!modelIds.includes(call.model)) throw new Error("Unsupported TypeSafe decision model");
      if (!isDecisionRequest(call.body)) throw new DecisionRequestError();
      const request = call.body as unknown as DecisionRequest;
      call.signal.throwIfAborted();
      const images =
        request.assets !== undefined ||
        Object.values(request.questions).some(
          (question) => (question as { type?: string } | null)?.type === "box",
        );
      const response = await api.fetch(endpoint, {
        account: call.account,
        secret: bearer,
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(images ? { "TypeSafe-Danger-Zone-Images": "true" } : {}),
        },
        body: JSON.stringify(buildDecisionRequest({ ...request, model: call.model })),
        signal: call.signal,
      });
      return mapDecisionResponse(response, request.questions, {
        decisionErrorFromResponse,
        parseDecisionResponse,
        DecisionWireParseError,
      });
    },
  };
}
