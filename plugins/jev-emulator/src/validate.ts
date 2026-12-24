import { isRecord } from "../../../shared/record";
import { normalizeBox, type BoxConvention, type ImageSize } from "./box";

export const PROBABILITY_SUM_TOLERANCE = 0.02;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const probability = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;

function description(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (finite(value)) return true;
  if (Array.isArray(value)) return value.every(description);
  return isRecord(value) && Object.values(value).every(description);
}

function probabilities(
  value: unknown,
  expected: readonly string[],
): Record<string, number> | undefined {
  if (!isRecord(value) || Object.keys(value).length !== expected.length) return undefined;
  if (!expected.every((key) => probability(value[key]))) return undefined;
  const result = Object.fromEntries(expected.map((key) => [key, value[key]])) as Record<
    string,
    number
  >;
  const sum = Object.values(result).reduce((total, item) => total + item, 0);
  return Math.abs(sum - 1) <= PROBABILITY_SUM_TOLERANCE ? result : undefined;
}

export interface ValidatedAnswers {
  answers: Record<string, unknown>;
  unansweredQuestions: string[];
}

export function validateAnswers(
  questions: Record<string, unknown>,
  rawAnswers: unknown,
  options: {
    boxConvention?: BoxConvention;
    imageSize?: ImageSize;
    imageSizeForQuestion?: (
      key: string,
      question: Record<string, unknown>,
    ) => ImageSize | undefined;
  } = {},
): ValidatedAnswers {
  const answers = Object.create(null) as Record<string, unknown>;
  const unansweredQuestions: string[] = [];
  const raw = isRecord(rawAnswers) ? rawAnswers : {};
  for (const [key, question] of Object.entries(questions)) {
    const answer = raw[key];
    const q = isRecord(question) ? question : undefined;
    const a = isRecord(answer) ? answer : undefined;
    if (!q || !a || typeof q.type !== "string") {
      unansweredQuestions.push(key);
      continue;
    }
    if (a.type !== q.type) {
      unansweredQuestions.push(key);
      continue;
    }
    if (q.type === "noul" && probability(a.noul)) {
      answers[key] = { type: "noul", noul: a.noul, source: "emulated" };
      continue;
    }
    if (q.type === "choice") {
      const criteria = isRecord(q.criteria) ? Object.keys(q.criteria) : [];
      const value = probabilities(a.probabilities, criteria);
      if (typeof a.choice === "string" && criteria.includes(a.choice) && value) {
        answers[key] = {
          type: "choice",
          choice: a.choice,
          probabilities: value,
          source: "emulated",
        };
        continue;
      }
    }
    if (q.type === "score") {
      const criteria = Array.isArray(q.criteria) ? q.criteria : [];
      const keys = criteria.map((_, index) => String(index));
      const value = probabilities(a.probabilities, keys);
      if (value) {
        const legend = Object.fromEntries(
          criteria.map((criterion, index) => [String(index), criterion]),
        );
        if (Object.values(legend).every(description)) {
          answers[key] = {
            type: "score",
            score: keys.reduce((sum, key, index) => sum + index * value[key]!, 0),
            legend,
            probabilities: value,
            source: "emulated",
          };
          continue;
        }
      }
    }
    if (q.type === "box") {
      const imageSize = options.imageSizeForQuestion?.(key, q) ?? options.imageSize;
      const box = normalizeBox(a.box, options.boxConvention ?? "n1000", imageSize);
      if (box) {
        answers[key] = {
          type: "box",
          box,
          source: "emulated",
        };
        continue;
      }
    }
    unansweredQuestions.push(key);
  }
  return {
    answers: Object.fromEntries(Object.entries(answers)),
    unansweredQuestions,
  };
}
