/** Pure helpers for the TypeSafe-compatible decision protocol. */
import { withoutKeys } from "./mask-secrets";

export interface DecisionRequest {
  model: string;
  state: unknown;
  questions: Record<string, unknown>;
  assets?: unknown;
}

export interface DecisionResult {
  model?: string;
  id?: string;
  provider?: string;
  answers: Record<string, unknown>;
  unansweredQuestions: string[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cost?: number;
  };
}

export interface DecisionWireError {
  status: number;
  code: string;
  message?: string;
  requestId?: string;
  retryAfter?: string;
}

export class DecisionWireParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionWireParseError";
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const probability = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;

function description(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(description);
  return record(value) && Object.values(value).every(description);
}

function readProbabilities(value: unknown, keys?: string[]): Record<string, number> | undefined {
  if (!record(value)) return undefined;
  const names = keys ?? Object.keys(value);
  if (Object.keys(value).length !== names.length) return undefined;
  if (!names.every((key) => Object.hasOwn(value, key) && probability(value[key]))) return undefined;
  return Object.fromEntries(names.map((key) => [key, value[key]])) as Record<string, number>;
}

function readBox(raw: unknown): Record<string, unknown> | undefined {
  if (!record(raw)) return undefined;
  const { left, top, right, bottom } = raw;
  if (
    !probability(left) ||
    !probability(top) ||
    !probability(right) ||
    !probability(bottom) ||
    left >= right ||
    top >= bottom
  )
    return undefined;
  return { left, top, right, bottom };
}

function readAnswer(raw: unknown, question?: Record<string, unknown>): unknown {
  if (!record(raw)) return undefined;
  const type = typeof question?.type === "string" ? question.type : raw.type;
  if (raw.type !== undefined && raw.type !== type) return undefined;
  if (type === "noul") return probability(raw.noul) ? { type: "noul", noul: raw.noul } : undefined;
  if (raw.confidence !== undefined && !probability(raw.confidence)) return undefined;
  if (type === "box") {
    const box = readBox(raw.box);
    if (!box) return undefined;
    return {
      type: "box",
      box,
      ...(probability(raw.confidence) ? { confidence: raw.confidence } : {}),
    };
  }
  const confidence = probability(raw.confidence) ? { confidence: raw.confidence } : {};
  if (type === "choice") {
    const criteria = record(question?.criteria) ? Object.keys(question.criteria) : undefined;
    const probabilities = readProbabilities(raw.probabilities, criteria);
    if (
      typeof raw.choice !== "string" ||
      (criteria !== undefined && !criteria.includes(raw.choice)) ||
      !probabilities
    )
      return undefined;
    return { type: "choice", choice: raw.choice, probabilities, ...confidence };
  }
  if (type === "score") {
    const criteria = Array.isArray(question?.criteria) ? question.criteria : undefined;
    const keys = criteria?.map((_, index) => String(index));
    const probabilities = readProbabilities(raw.probabilities, keys);
    if (
      !finite(raw.score) ||
      (keys !== undefined && (raw.score < 0 || raw.score > keys.length - 1)) ||
      !probabilities ||
      !record(raw.legend)
    )
      return undefined;
    const legendKeys = keys ?? Object.keys(raw.legend);
    const legend = raw.legend;
    if (
      Object.keys(legend).length !== legendKeys.length ||
      !legendKeys.every((key) => Object.hasOwn(legend, key) && description(legend[key]))
    )
      return undefined;
    return {
      type: "score",
      score: raw.score,
      probabilities,
      ...confidence,
      legend: Object.fromEntries(legendKeys.map((key) => [key, legend[key]])),
    };
  }
  return undefined;
}

function readUsage(raw: unknown): DecisionResult["usage"] {
  if (!record(raw)) return undefined;
  const usage: NonNullable<DecisionResult["usage"]> = {};
  if (
    typeof raw.input_tokens === "number" &&
    Number.isSafeInteger(raw.input_tokens) &&
    raw.input_tokens >= 0
  )
    usage.inputTokens = raw.input_tokens;
  if (
    typeof raw.output_tokens === "number" &&
    Number.isSafeInteger(raw.output_tokens) &&
    raw.output_tokens >= 0
  )
    usage.outputTokens = raw.output_tokens;
  if (finite(raw.cost) && raw.cost >= 0) usage.cost = raw.cost;
  return Object.keys(usage).length ? usage : undefined;
}

export function buildDecisionRequest(req: DecisionRequest): unknown {
  return {
    model: req.model,
    state: req.state,
    questions: req.questions,
    ...(req.assets !== undefined ? { assets: req.assets } : {}),
  };
}

/** Parse a response and optionally validate answer keys against the request questions. */
export function parseDecisionResponse(
  raw: unknown,
  questions?: Record<string, unknown>,
): DecisionResult {
  if (!record(raw) || !record(raw.answers))
    throw new DecisionWireParseError("decisions: response has no answer map");

  const answers: Record<string, unknown> = {};
  const unansweredQuestions: string[] = [];
  const keys = questions ? Object.keys(questions) : Object.keys(raw.answers);
  for (const key of keys) {
    if (!Object.hasOwn(raw.answers, key)) {
      if (questions) unansweredQuestions.push(key);
      continue;
    }
    const answer = readAnswer(
      raw.answers[key],
      questions?.[key] as Record<string, unknown> | undefined,
    );
    if (answer !== undefined) answers[key] = answer;
    else if (questions) unansweredQuestions.push(key);
  }

  const usage = readUsage(raw.usage);
  return {
    answers,
    unansweredQuestions,
    ...(typeof raw.model === "string" && raw.model.length ? { model: raw.model } : {}),
    ...(typeof raw.id === "string" ? { id: raw.id } : {}),
    ...(typeof raw.provider === "string" ? { provider: raw.provider } : {}),
    ...(usage ? { usage } : {}),
  };
}

function errorMessage(raw: unknown): string | undefined {
  if (!record(raw)) return undefined;
  const detail = record(raw.detail) ? raw.detail : undefined;
  const error = record(raw.error) ? raw.error : undefined;
  const validationMessage = Array.isArray(raw.detail)
    ? raw.detail.find((item) => record(item) && typeof item.msg === "string")?.msg
    : undefined;
  return [detail?.message, error?.message, raw.message, validationMessage].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
}

/** Extract a short diagnostic from recognized error fields only. */
export function providerErrorMessage(raw: unknown): string | undefined {
  if (!record(raw)) return undefined;
  const error = record(raw.error) ? raw.error : undefined;
  const metadata = record(error?.metadata) ? error.metadata : undefined;
  let upstream = metadata?.raw;
  if (typeof upstream === "string") {
    try {
      upstream = JSON.parse(upstream);
    } catch {
      // Some providers return a plain-text upstream diagnostic.
    }
  }
  const message =
    (typeof upstream === "string" && upstream.trim() ? upstream : errorMessage(upstream)) ??
    errorMessage(raw);
  if (!message) return undefined;
  // Bounded, because an answer can be of any length.
  return withoutKeys(message.slice(0, 4096))
    .replace(/[\r\n\t]/g, " ")
    .trim()
    .slice(0, 300);
}

export function decisionErrorFromResponse(
  status: number,
  body: string,
  headers: Headers,
): DecisionWireError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = undefined;
  }
  const root = record(parsed) ? parsed : undefined;
  const nested = root && record(root.error) ? root.error : undefined;
  const candidate = [nested?.code, root?.code, nested?.type].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const message = providerErrorMessage(parsed);
  const hasDetails = Array.isArray(root?.detail);
  const quota = candidate?.toLowerCase().includes("quota") ?? false;
  const code = quota ? "quota" : hasDetails || status === 422 ? "invalid_request" : "http_error";
  return {
    status,
    code,
    ...(message && { message }),
    ...((headers.get("x-request-id") ?? headers.get("request-id"))
      ? { requestId: headers.get("x-request-id") ?? headers.get("request-id")! }
      : {}),
    ...(headers.get("retry-after") ? { retryAfter: headers.get("retry-after")! } : {}),
  };
}
