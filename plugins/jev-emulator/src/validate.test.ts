import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAnswers, PROBABILITY_SUM_TOLERANCE } from "./validate";

test("malformed, out-of-range, and non-summing probabilities leave questions unanswered", () => {
  const questions = {
    valid: { type: "choice", criteria: { yes: "yes", no: "no" } },
    malformed: { type: "choice", criteria: { yes: "yes", no: "no" } },
    outOfRange: { type: "noul" },
    notSumming: { type: "score", criteria: ["low", "high"] },
  };
  const result = validateAnswers(questions, {
    valid: {
      type: "choice",
      choice: "yes",
      probabilities: { yes: 0.7, no: 0.3 },
    },
    malformed: { type: "choice", choice: "yes" },
    outOfRange: { type: "noul", noul: 1.2 },
    notSumming: {
      type: "score",
      score: 1,
      legend: { "0": "low", "1": "high" },
      probabilities: { "0": 0.2, "1": 0.2 },
    },
  });
  assert.deepEqual(Object.keys(result.answers), ["valid"]);
  assert.deepEqual(result.unansweredQuestions.sort(), ["malformed", "notSumming", "outOfRange"]);
  assert.ok(PROBABILITY_SUM_TOLERANCE > 0);
});

test("all returned answers carry the emulated source", () => {
  const result = validateAnswers(
    { answer: { type: "noul" } },
    { answer: { type: "noul", noul: 0.5 } },
  );
  assert.deepEqual(result.answers.answer, {
    type: "noul",
    noul: 0.5,
    source: "emulated",
  });
});

test("an invalid box leaves that question unanswered", () => {
  const result = validateAnswers(
    { target: { type: "box" } },
    { target: { type: "box", box: { left: 4, top: 4, right: 3, bottom: 8 } } },
    { boxConvention: "n1000" },
  );
  assert.deepEqual(result.answers, {});
  assert.deepEqual(result.unansweredQuestions, ["target"]);
});

test("n1000 boxes outside the coordinate range are unanswered", () => {
  const result = validateAnswers(
    { target: { type: "box" } },
    {
      target: { type: "box", box: { left: 0, top: 0, right: 1001, bottom: 1 } },
    },
    { boxConvention: "n1000" },
  );
  assert.deepEqual(result.answers, {});
  assert.deepEqual(result.unansweredQuestions, ["target"]);
});

test("score legends are filled from the question criteria", () => {
  const result = validateAnswers(
    { rating: { type: "score", criteria: ["low", "high"] } },
    {
      rating: {
        type: "score",
        score: 17,
        probabilities: { "0": 0.1, "1": 0.9 },
      },
    },
  );
  assert.deepEqual(result.answers.rating, {
    type: "score",
    score: 0.9,
    legend: { "0": "low", "1": "high" },
    probabilities: { "0": 0.1, "1": 0.9 },
    source: "emulated",
  });
});
