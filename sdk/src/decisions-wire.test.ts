import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDecisionRequest,
  decisionErrorFromResponse,
  parseDecisionResponse,
  providerErrorMessage,
} from "./decisions-wire";

const questions = {
  route: {
    type: "choice",
    instructions: "Synthetic routing question",
    criteria: { alpha: null, beta: "Synthetic option" },
  },
  box: { type: "box", instructions: "Synthetic box question" },
} as const;

const request = {
  model: "synthetic-jev",
  state: { image: "shot-1" },
  questions,
  assets: {
    "shot-1": { type: "image", format: "png", data_base64: "aGVsbG8=" },
  },
};

const answer = {
  route: {
    type: "choice",
    choice: "alpha",
    probabilities: { alpha: 0.8, beta: 0.2 },
  },
  box: {
    type: "box",
    box: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.9 },
  },
};

for (const [provider, model] of [
  ["synthetic-typesafe", "synthetic-typesafe-model"],
  ["synthetic-openrouter", "synthetic-openrouter-model"],
] as const) {
  test(`parse accepts the ${provider} synthetic fixture`, () => {
    const result = parseDecisionResponse(
      {
        id: `synthetic-${provider}-id`,
        model,
        provider,
        answers: answer,
        usage: { input_tokens: 10, output_tokens: 4, cost: 0 },
      },
      questions,
    );
    assert.equal(result.model, model);
    assert.equal(result.provider, provider);
    assert.deepEqual(result.answers, answer);
    assert.deepEqual(result.unansweredQuestions, []);
  });
}

test("buildDecisionRequest preserves the documented wire fields", () => {
  assert.deepEqual(buildDecisionRequest(request), request);
});

test("box values outside 0..1 or with left >= right are rejected", () => {
  for (const box of [
    { left: -0.1, top: 0.1, right: 0.5, bottom: 0.5 },
    { left: 0.1, top: 0.1, right: 1.1, bottom: 0.5 },
    { left: 0.5, top: 0.1, right: 0.5, bottom: 0.5 },
    { left: 0.1, top: 0.8, right: 0.5, bottom: 0.2 },
  ]) {
    const result = parseDecisionResponse(
      {
        answers: { box: { type: "box", box } },
      },
      { box: questions.box },
    );
    assert.deepEqual(result.answers, {});
    assert.deepEqual(result.unansweredQuestions, ["box"]);
  }
});

test("422 detail arrays become a DecisionWireError", () => {
  assert.deepEqual(
    decisionErrorFromResponse(
      422,
      JSON.stringify({
        detail: [{ loc: ["body", "questions"], msg: "required" }],
      }),
      new Headers({ "x-request-id": "synthetic-request", "retry-after": "3" }),
    ),
    {
      status: 422,
      code: "invalid_request",
      message: "required",
      requestId: "synthetic-request",
      retryAfter: "3",
    },
  );
});

test("invalid confidence leaves a box unanswered", () => {
  const result = parseDecisionResponse(
    {
      answers: {
        box: {
          type: "box",
          box: { left: 0.1, top: 0.1, right: 0.8, bottom: 0.8 },
          confidence: 2,
        },
      },
    },
    { box: questions.box },
  );
  assert.deepEqual(result.answers, {});
  assert.deepEqual(result.unansweredQuestions, ["box"]);
});

test("a noul answer with out-of-range confidence is still answered", () => {
  const result = parseDecisionResponse(
    {
      answers: { answer: { type: "noul", noul: 0.7, confidence: 2 } },
    },
    { answer: { type: "noul", instructions: "synthetic" } },
  );
  assert.deepEqual(result.answers, { answer: { type: "noul", noul: 0.7 } });
  assert.deepEqual(result.unansweredQuestions, []);
});

test("preserves request question order in unansweredQuestions", () => {
  const result = parseDecisionResponse(
    { answers: { extra: { type: "noul", noul: 0.5 } } },
    {
      first: { type: "noul", instructions: "first" },
      second: { type: "noul", instructions: "second" },
    },
  );
  assert.deepEqual(result.unansweredQuestions, ["first", "second"]);
  assert.deepEqual(result.answers, {});
});

test("rejects choice and score answers with malformed distributions", () => {
  const choice = parseDecisionResponse(
    {
      answers: {
        choice: {
          type: "choice",
          choice: "alpha",
          probabilities: { alpha: 0.5 },
        },
      },
    },
    {
      choice: {
        type: "choice",
        instructions: "choice",
        criteria: { alpha: null, beta: null },
      },
    },
  );
  assert.deepEqual(choice.unansweredQuestions, ["choice"]);

  const score = parseDecisionResponse(
    {
      answers: {
        score: {
          type: "score",
          score: 0.5,
          probabilities: { "0": 1 },
          legend: { "0": "low", "1": "high" },
        },
      },
    },
    {
      score: {
        type: "score",
        instructions: "score",
        criteria: ["low", "high"],
      },
    },
  );
  assert.deepEqual(score.unansweredQuestions, ["score"]);
});

test("reports only valid usage fields", () => {
  const result = parseDecisionResponse({
    answers: {},
    usage: {
      input_tokens: 10,
      output_tokens: -1,
      cost: Number.NaN,
      ignored: 4,
    },
  });
  assert.deepEqual(result.usage, { inputTokens: 10 });
});

for (const [label, message, secret] of [
  ["Basic header", "Authorization: Basic Zml4dHVyZTpwYXNz", "Zml4dHVyZTpwYXNz"],
  ["JSON api key", '{"api_key": "fixtureabcd", "password": "fixturepass"}', "fixtureabcd"],
  ["JSON password", '{"api_key": "fixtureabcd", "password": "fixturepass"}', "fixturepass"],
  ["JSON authorization", '{"authorization":"Basic Zml4dHVyZTpwYXNz"}', "Zml4dHVyZTpwYXNz"],
  ["access token", "access_token: fixturetoken", "fixturetoken"],
  ["client secret", "client_secret=fixturesecret", "fixturesecret"],
  ["refresh token", "refresh_token=fixturetoken", "fixturetoken"],
  ["gsk key", "Invalid API key gsk_fixture123456789012345", "gsk_fixture123456789012345"],
  ["hf key", "Invalid API key hf_fixture123456789012345", "hf_fixture123456789012345"],
  ["xai key", "Invalid API key xai-fixture123456789012345", "xai-fixture123456789012345"],
  ["unprefixed key", "API key not valid: fixture123456789012345", "fixture123456789012345"],
  ["sk prefix", "Rejected sk-fixtureonly", "sk-fixtureonly"],
  ["pk prefix", "Rejected pk-fixtureonly", "pk-fixtureonly"],
  ["query string", "See https://example.invalid/?value=fixtureonly", "fixtureonly"],
] as const) {
  test(`provider errors redact ${label}`, () => {
    const result = providerErrorMessage({ message });
    assert.ok(result);
    assert.ok(result.includes("[REDACTED]"));
    assert.ok(!result.includes(secret));
  });
}

for (const stringify of [false, true]) {
  test(`provider errors prefer the upstream metadata message (string=${stringify})`, () => {
    const upstream = {
      error: { message: "Invalid dimensions. password=fixturepass" },
    };
    assert.equal(
      providerErrorMessage({
        error: {
          message: "Provider returned error",
          metadata: { raw: stringify ? JSON.stringify(upstream) : upstream },
        },
      }),
      "Invalid dimensions. [REDACTED]",
    );
  });
}

for (const [message, secret] of [
  ['Authorization: Basic "fixturepass"', "fixturepass"],
  ["Authorization: Token fixturevalue", "fixturevalue"],
  ['"client_secret" : "fixture value"', "fixture value"],
  ["Token fixture-token", "fixture-token"],
] as const) {
  test(`provider errors redact quoted or scheme credentials (${message.split(" ")[0]})`, () => {
    const result = providerErrorMessage({ message });
    assert.ok(result?.includes("[REDACTED]"));
    assert.ok(!result.includes(secret));
  });
}

for (const [message, secret] of [
  ["API key not valid: abcd1234efgh5678", "abcd1234efgh5678"],
  ["API key invalid: fixtureonly", "fixtureonly"],
  ["API key incorrect: fixtureonly", "fixtureonly"],
  ["Rejected hf_abcdefghijklmnop", "hf_abcdefghijklmnop"],
  ["Rejected gsk_fixtureonly", "gsk_fixtureonly"],
  ["Rejected xai-fixtureonly", "xai-fixtureonly"],
  [String.raw`{\"api_key\": \"fixtureonly\"}`, "fixtureonly"],
] as const) {
  test("redacts credential shape " + message.split(":")[0], () => {
    const result = providerErrorMessage({ message });
    assert.ok(result?.includes("[REDACTED]"));
    assert.ok(!result.includes(secret));
  });
}

test("provider diagnostics preserve model ids and redact an unbroken random token", () => {
  const models = ["claude-sonnet-4-5-20250929", "meta-llama/llama-3.3-70b-instruct"];
  const token = "abc123def456ghi789jkl012mno345pq";
  const message = models.join(" ") + " " + token;
  assert.equal(providerErrorMessage({ message }), models.join(" ") + " [REDACTED]");
});

test("provider diagnostics bound redaction work for large hyphenated input", () => {
  const message = "a-".repeat(32768);
  const start = performance.now();
  assert.equal(providerErrorMessage({ message })?.length, 300);
  assert.ok(performance.now() - start < 100);
});

test("provider diagnostics use redacted plain-text upstream metadata", () => {
  assert.equal(
    providerErrorMessage({
      error: {
        message: "Provider returned error",
        metadata: { raw: "Upstream refused API key not valid: fixtureonly" },
      },
    }),
    "Upstream refused API [REDACTED]",
  );
});

test("provider diagnostics redact quoted credentials extending beyond the input cap", () => {
  const message = 'Error: "api_key": "' + "fixture".repeat(1000) + '"';
  assert.equal(providerErrorMessage({ message }), 'Error: "[REDACTED]');
});
