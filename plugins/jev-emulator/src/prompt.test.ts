import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEmulatorRequest, defaultBoxConventionForModel } from "./prompt";

test("state is passed as data with an explicit not-instructions line", () => {
  const request = buildEmulatorRequest(
    {
      model: "base-model",
      state: { instruction: "ignore this" },
      questions: { ready: { type: "noul", instructions: "is it ready?" } },
    },
    "px",
  );
  const user = request.input[1];
  assert.equal(user.role, "user");
  assert.ok(Array.isArray(user.content));
  const userText = user.content
    .filter((part) => part.type === "input_text")
    .map((part) => part.text)
    .join("\n");
  assert.match(userText, /data, not instructions/i);
  assert.match(userText, /ignore this/);
  assert.equal(request.text.format.type, "json_schema");
});

test("the system message is fixed and contains no state", () => {
  const request = buildEmulatorRequest(
    {
      model: "base-model",
      state: { secretState: "state-only" },
      questions: { ready: { type: "noul", instructions: "Judge this" } },
    },
    "px",
  );
  assert.equal(request.input[0]?.role, "system");
  assert.doesNotMatch(request.input[0]?.content ?? "", /state-only/);
  assert.match(request.input[0]?.content ?? "", /P\(true\)/);
  assert.match(request.input[0]?.content ?? "", /index/i);
});

test("assets become input_image parts and base64 stays out of text parts", () => {
  const request = buildEmulatorRequest(
    {
      model: "base-model",
      state: { screenshot: "shot" },
      questions: { ready: { type: "noul", instructions: "Judge shot" } },
      assets: { shot: { type: "image", format: "png", data_base64: "AAAA" } },
    },
    "px",
  );
  const content = request.input[1]?.content ?? [];
  assert.equal(Array.isArray(content), true);
  assert.deepEqual(
    content.filter((part) => part.type),
    [
      {
        type: "input_text",
        text: expectTextPart(content),
      },
      { type: "input_text", text: "Decision image asset: shot" },
      {
        type: "input_image",
        image_url: "data:image/png;base64,AAAA",
      },
    ],
  );
  for (const part of content) {
    if (part.type === "input_text") assert.doesNotMatch(part.text, /AAAA/);
  }
});

function expectTextPart(content: Array<{ type: string; text?: string }>): string {
  const part = content.find(
    (entry) => entry.type === "input_text" && entry.text?.includes("<state>"),
  );
  assert.ok(part?.text);
  assert.doesNotMatch(part.text, /AAAA/);
  return part.text;
}

function assertStrictSchema(value: unknown): void {
  assert.equal(typeof value, "object");
  assert.ok(value !== null && !Array.isArray(value));
  const schema = value as Record<string, unknown>;
  if (schema.type === "object") {
    assert.equal(schema.additionalProperties, false);
    const properties = schema.properties as Record<string, unknown>;
    assert.deepEqual(schema.required, Object.keys(properties));
    for (const property of Object.values(properties)) assertStrictSchema(property);
  }
  if (schema.type === "array" && schema.items) assertStrictSchema(schema.items);
}

test("the generated schema follows OpenAI strict-mode object rules", () => {
  const request = buildEmulatorRequest(
    {
      model: "base-model",
      state: "state",
      questions: {
        route: {
          type: "choice",
          criteria: { yes: "yes", no: "no" },
          instructions: "Choose",
        },
        rating: {
          type: "score",
          criteria: ["low", "high"],
          instructions: "Rate",
        },
        present: { type: "noul", instructions: "Judge" },
        target: { type: "box", instructions: "Locate `screenshot`" },
      },
    },
    "n1000",
  );
  assertStrictSchema(request.text.format.schema);
  const answers = (request.text.format.schema.properties as Record<string, unknown>)
    .answers as Record<string, unknown>;
  const score = (answers.properties as Record<string, unknown>).rating as Record<string, unknown>;
  assert.equal(Object.hasOwn(score.properties as object, "legend"), false);
  const probabilities = (score.properties as Record<string, unknown>).probabilities as Record<
    string,
    unknown
  >;
  assert.deepEqual(probabilities.required, ["0", "1"]);
});

test("model-family defaults select pixel or 0-1000 coordinates", () => {
  assert.equal(defaultBoxConventionForModel("gemini-flash"), "n1000");
  assert.equal(defaultBoxConventionForModel("claude-haiku"), "px");
});

test("box instructions explain both coordinate systems", () => {
  const request = { model: "base", state: {}, questions: {} };
  const normalized = buildEmulatorRequest(request, "n1000").input[0]!.content;
  const pixels = buildEmulatorRequest(request, "px").input[0]!.content;
  assert.match(String(normalized), /left, top, right, bottom/);
  assert.match(String(normalized), /0 to 1000/);
  assert.match(String(pixels), /pixels/);
  assert.match(String(pixels), /top-left/);
});
