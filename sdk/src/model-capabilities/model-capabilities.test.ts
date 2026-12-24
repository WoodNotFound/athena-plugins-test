import assert from "node:assert/strict";
import { test } from "node:test";
import openRouterFixture from "./__fixtures__/openrouter.json";
import modelsDevFixture from "./__fixtures__/models-dev.json";
import {
  crossCheck,
  fromModelsDev,
  fromOpenRouter,
  matchModelsDev,
  matchOpenRouter,
} from "./index";

const openRouter = openRouterFixture.data.map((raw) => {
  const entry = fromOpenRouter(raw);
  assert.ok(entry);
  return entry;
});
const modelsDev = Object.entries(modelsDevFixture).flatMap(([provider, data]) =>
  Object.values(data.models).map((raw) => {
    const entry = fromModelsDev(raw, provider);
    assert.ok(entry);
    return entry;
  }),
);

test("a vendor-qualified id with only another vendor's models.dev entry matches nothing", () => {
  const other = modelsDev.filter((entry) => entry.provider === "azure");
  assert.equal(matchModelsDev("openai/gpt-4o-mini", other), undefined);
  assert.equal(matchModelsDev("gpt-4o-mini", other, "openai"), undefined);
  assert.equal(matchOpenRouter("azure/gpt-4o-mini", openRouter), undefined);
});

test("an exact id wins", () => {
  const original = openRouter.find((entry) => entry.id === "openai/gpt-4o-mini")!;
  // This snapshot has no two OpenRouter ids with the same base name.
  const collision = { ...original, id: "azure/gpt-4o-mini" };
  assert.deepEqual(matchOpenRouter("OPENAI/GPT-4O-MINI", [collision, original]), original);
  const exact = { ...original, id: "gpt-4o-mini" };
  assert.deepEqual(matchOpenRouter(exact.id, [original, collision, exact]), exact);
  assert.equal(matchOpenRouter(exact.id, [exact, exact, original]), undefined);
});

test("a base name is used only when exactly one entry matches", () => {
  assert.equal(matchOpenRouter("GPT-4O-MINI", openRouter)?.id, "openai/gpt-4o-mini");
  assert.equal(matchOpenRouter("missing", openRouter), undefined);
  const original = openRouter.find((entry) => entry.id === "openai/gpt-4o-mini")!;
  assert.equal(matchOpenRouter("gpt-4o-mini", [original, original]), undefined);
});

test("same-name models of two vendors match nothing", () => {
  const original = openRouter.find((entry) => entry.id === "openai/gpt-4o-mini")!;
  const collision = { ...original, id: "azure/gpt-4o-mini" };
  assert.equal(matchOpenRouter("gpt-4o-mini", [original, collision]), undefined);
  assert.equal(matchModelsDev("another-vendor/gpt-4o-mini", modelsDev), undefined);
});

test("variant suffixes match only themselves", () => {
  const preview = "google/gemini-3.1-pro-preview";
  assert.equal(matchOpenRouter(preview, openRouter)?.id, preview);
  assert.equal(matchOpenRouter(preview + ":batch", openRouter)?.id, preview + ":batch");
  assert.equal(matchOpenRouter("gemini-3.1-pro-preview:batch", openRouter), undefined);
  assert.equal(matchOpenRouter(preview + ":free", openRouter), undefined);
  assert.equal(matchOpenRouter("gemini-3.1-pro", openRouter), undefined);
  assert.equal(matchOpenRouter("gemini-3.1-pro-preview", openRouter)?.id, preview);
  const free = "google/gemma-4-26b-a4b-it:free";
  assert.equal(matchOpenRouter(free.toUpperCase(), openRouter)?.id, free);
  assert.equal(matchOpenRouter("gemma-4-26b-a4b-it", openRouter)?.id, free.split(":")[0]);
  assert.equal(matchModelsDev(preview + ":batch", modelsDev), undefined);
  assert.equal(matchModelsDev("gemini-3.1-pro", modelsDev), undefined);
  const variant = modelsDev.find((entry) => entry.id.endsWith(":tee"))!;
  assert.equal(matchModelsDev(variant.id.split("/")[1]!, modelsDev), undefined);
  // The exact id still needs the correct provider.
  assert.equal(matchModelsDev(variant.id, modelsDev), undefined);
  const direct = { ...variant, provider: "google" };
  assert.deepEqual(matchModelsDev(variant.id, [direct]), direct);
  assert.equal(matchModelsDev(variant.id.split(":")[0]!, [direct]), undefined);
});

test("models.dev prefers the vendor entry, comparing keys without punctuation", () => {
  const direct = modelsDev.find((entry) => entry.provider === "xai" && entry.id === "grok-4.6")!;
  assert.deepEqual(matchModelsDev("X-AI/GROK-4.6", modelsDev), direct);
  assert.deepEqual(matchModelsDev("grok-4.6", modelsDev, "X-AI"), direct);
  assert.equal(matchModelsDev("openai/grok-4.6", modelsDev, "xai"), undefined);
  assert.equal(matchModelsDev("grok-4.6", [direct, direct], "xai"), undefined);
});

test("several models.dev hits without a vendor keep only agreed values", () => {
  assert.deepEqual(matchModelsDev("gemini-3.1-pro-preview", modelsDev)?.caps, {
    text: true,
    vision: true,
    imageOutput: false,
    tools: true,
    contextWindow: 1048576,
  });
  assert.deepEqual(matchModelsDev("grok-4.6", modelsDev)?.caps, {
    text: true,
    vision: true,
    audio: false,
    video: false,
    imageOutput: false,
    tools: true,
  });
  const known = fromModelsDev({ id: "example", tool_call: true }, "a")!;
  const unknown = fromModelsDev({ id: "example" }, "b")!;
  assert.deepEqual(matchModelsDev("example", [known, unknown])?.caps, {});
});

test("results do not depend on catalog order", () => {
  const reversedOr = [...openRouter].reverse();
  const reversedMd = [...modelsDev].reverse();
  for (const id of [
    "gemini-3.1-pro-preview",
    "google/gemini-3.1-pro-preview:batch",
    "grok-4.6",
    "x-ai/grok-4.6",
    "missing",
  ]) {
    assert.deepEqual(matchOpenRouter(id, openRouter), matchOpenRouter(id, reversedOr));
    assert.deepEqual(matchModelsDev(id, modelsDev), matchModelsDev(id, reversedMd));
  }
});

test("both agree → both", () => {
  const a = matchOpenRouter("openai/gpt-4o-mini", openRouter)!.caps;
  const b = matchModelsDev("openai/gpt-4o-mini", modelsDev)!.caps;
  assert.deepEqual(crossCheck(a, b), {
    text: true,
    vision: true,
    audio: false,
    video: false,
    imageOutput: false,
    tools: true,
    contextWindow: 128000,
    source: "both",
  });
});

test("one side only → that side", () => {
  assert.deepEqual(crossCheck({ text: true }), {
    text: true,
    source: "openrouter",
    missing: ["models.dev"],
  });
  assert.deepEqual(crossCheck(undefined, { tools: false }), {
    tools: false,
    source: "models.dev",
    missing: ["openrouter"],
  });
  assert.deepEqual(crossCheck(), { missing: ["openrouter", "models.dev"] });
});

test("yes and no → no with a conflict", () => {
  assert.deepEqual(
    crossCheck(
      {
        text: true,
        vision: false,
        audio: true,
        video: false,
        imageOutput: true,
        tools: false,
      },
      {
        text: false,
        vision: true,
        audio: false,
        video: true,
        imageOutput: false,
        tools: true,
      },
    ),
    {
      text: false,
      vision: false,
      audio: false,
      video: false,
      imageOutput: false,
      tools: false,
      source: "both",
      conflicts: ["text", "vision", "audio", "video", "imageOutput", "tools"],
    },
  );
});

test("yes and unknown → yes", () => {
  assert.deepEqual(crossCheck({ vision: true, tools: false }, { audio: true, text: false }), {
    vision: true,
    tools: false,
    audio: true,
    text: false,
    source: "both",
  });
});

test("the window takes the smaller positive value; a difference under 5% is not a conflict", () => {
  assert.deepEqual(crossCheck({ contextWindow: 100000 }, { contextWindow: 104000 }), {
    contextWindow: 100000,
    source: "both",
  });
  assert.deepEqual(crossCheck({ contextWindow: 100000 }, { contextWindow: 105000 }), {
    contextWindow: 100000,
    source: "both",
    conflicts: ["contextWindow"],
  });
  assert.deepEqual(crossCheck({ contextWindow: 128000 }, { contextWindow: 64000 }), {
    contextWindow: 64000,
    source: "both",
    conflicts: ["contextWindow"],
  });
  assert.equal(
    fromOpenRouter({
      id: "example",
      context_length: 100,
      top_provider: { context_length: 90 },
    })?.caps.contextWindow,
    90,
  );
  assert.equal(
    fromOpenRouter({
      id: "example",
      context_length: 90,
      top_provider: { context_length: 100 },
    })?.caps.contextWindow,
    90,
  );
});

test("embedding outputs do not conflict on text", () => {
  const a = matchOpenRouter("openai/text-embedding-3-small", openRouter)!.caps;
  const b = matchModelsDev("openai/text-embedding-3-small", modelsDev)!.caps;
  assert.equal(a.text, false);
  assert.equal(b.text, true);
  assert.deepEqual(crossCheck(a, b), {
    text: false,
    vision: false,
    audio: false,
    video: false,
    imageOutput: false,
    tools: false,
    contextWindow: 8191,
    source: "both",
  });
  assert.deepEqual(crossCheck(b, a), crossCheck(a, b));
  assert.deepEqual(crossCheck(a, { ...b, tools: true }).conflicts, ["tools"]);
  assert.deepEqual(crossCheck({ ...a }, b), crossCheck(a, b));
  assert.deepEqual(JSON.parse(JSON.stringify(a)), {
    text: false,
    vision: false,
    audio: false,
    video: false,
    imageOutput: false,
    tools: false,
    contextWindow: 8192,
  });
});

test("a zero or missing window is unknown", () => {
  assert.equal(
    matchOpenRouter("x-ai/grok-imagine-video", openRouter)?.caps.contextWindow,
    undefined,
  );
  assert.equal(matchModelsDev("openai/gpt-image-2", modelsDev)?.caps.contextWindow, undefined);
  assert.equal(fromModelsDev({ id: "example" }, "provider")?.caps.contextWindow, undefined);
  assert.equal(
    fromOpenRouter({
      id: "example",
      context_length: 0,
      top_provider: { context_length: 100 },
    })?.caps.contextWindow,
    100,
  );
  // A zero window is no fact: only the side with a real window counts.
  assert.deepEqual(crossCheck({ contextWindow: 0 }, { contextWindow: 100 }), {
    contextWindow: 100,
    source: "models.dev",
  });
  assert.deepEqual(crossCheck({ contextWindow: 0 }, {}), {});
});

test("an unreadable catalog is missing, a read catalog without the model is not", () => {
  assert.deepEqual(crossCheck(null, { tools: true }), {
    tools: true,
    source: "models.dev",
  });
  assert.deepEqual(crossCheck(undefined, { tools: true }), {
    tools: true,
    source: "models.dev",
    missing: ["openrouter"],
  });
  assert.deepEqual(crossCheck(null, null), {});
});

test("OpenRouter router entries match only by their exact id", () => {
  const entries = [
    { id: "openrouter/auto", caps: { text: true } },
    { id: "openrouter/free", caps: { text: true } },
  ];
  assert.equal(matchOpenRouter("auto", entries as never), undefined);
  assert.equal(matchOpenRouter("openrouter/auto", entries as never)?.id, "openrouter/auto");
});

test("a listed modality set makes missing items false, an absent one leaves them unknown", () => {
  assert.deepEqual(
    fromOpenRouter({
      id: "example",
      architecture: { input_modalities: ["image"], output_modalities: [] },
      supported_parameters: [],
    })?.caps,
    {
      vision: true,
      audio: false,
      video: false,
      text: false,
      imageOutput: false,
      tools: false,
    },
  );
  assert.deepEqual(
    fromModelsDev({ id: "example", modalities: { output: ["image"] } }, "provider")?.caps,
    {
      text: false,
      imageOutput: true,
    },
  );
  assert.deepEqual(fromOpenRouter({ id: "example", architecture: {} })?.caps, {});
  assert.deepEqual(fromModelsDev({ id: "example", modalities: {} }, "provider")?.caps, {});
  assert.equal(matchOpenRouter("google/gemini-3.1-pro-preview", openRouter)?.caps.audio, true);
  assert.equal(matchOpenRouter("google/gemini-3.1-pro-preview", openRouter)?.caps.video, true);
  assert.equal(matchOpenRouter("openai/gpt-image-2", openRouter)?.caps.imageOutput, true);
});

test("parsers reject malformed entries without throwing", () => {
  for (const raw of [null, undefined, 1, [], {}, { id: 42 }, { id: "" }, { id: " " }]) {
    assert.equal(fromOpenRouter(raw), undefined);
    assert.equal(fromModelsDev(raw, "provider"), undefined);
  }
});

test("parsers leave malformed fields unknown and keep valid fields", () => {
  assert.deepEqual(
    fromOpenRouter({
      id: "example",
      architecture: {
        input_modalities: [null, "image"],
        output_modalities: "text",
      },
      supported_parameters: [1, "tools"],
      context_length: "100",
      top_provider: { context_length: 12.5 },
    }),
    { id: "example", caps: {} },
  );
  assert.deepEqual(
    fromModelsDev(
      {
        id: "example",
        modalities: { input: 1, output: ["text"] },
        tool_call: "true",
        limit: { context: -10 },
      },
      "provider",
    ),
    {
      id: "example",
      provider: "provider",
      caps: { text: true, imageOutput: false },
    },
  );
  for (const value of [null, [], "bad", 42]) {
    assert.deepEqual(
      fromOpenRouter({
        id: "example",
        architecture: value,
        top_provider: value,
      })?.caps,
      {},
    );
    assert.deepEqual(
      fromModelsDev({ id: "example", modalities: value, limit: value }, "provider")?.caps,
      {},
    );
  }
});
