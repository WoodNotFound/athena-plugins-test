import assert from "node:assert/strict";
import { test } from "node:test";

import { MODEL_CATEGORIES } from "./model-category";
import { listsModel, servesNeeds, unmetForCategory, unmetNeed } from "./model-needs";
import type { ProviderModel, RequestKind } from "./model-provider";

const provider = {
  supports: ["responses", "chat", "embeddings", "images"] as RequestKind[],
};
const model = (
  capabilities: ProviderModel["capabilities"] = {},
  rest: Partial<ProviderModel> = {},
): ProviderModel => ({ id: "m", capabilities, ...rest });
const drawer = model({
  imageApis: ["images"],
  vision: true,
  catalog: { text: false, vision: true, imageOutput: true, tools: false },
});
const writer = model({
  imageApis: ["images", "chat"],
  tools: true,
  catalog: { text: true, imageOutput: false, tools: true, vision: false },
});

test("a model that only draws is not one that writes, and the other way round", () => {
  assert.equal(unmetNeed(provider, drawer, ["text"]), "model_lacks_text");
  assert.equal(unmetNeed(provider, writer, ["text"]), undefined);
  assert.equal(unmetNeed(provider, drawer, ["image"]), undefined);
  assert.equal(unmetNeed(provider, writer, ["image"]), "model_lacks_image_output");
});

test("a model listed as drawing, with no word of text, only draws", () => {
  assert.equal(
    unmetNeed(provider, model({ catalog: { imageOutput: true } }), ["text"]),
    "model_lacks_text",
  );
  assert.equal(
    unmetNeed(provider, model({ catalog: { imageOutput: true, text: true } }), ["text"]),
    undefined,
  );
});

test("needs add up", () => {
  assert.equal(unmetNeed(provider, writer, ["text", "tools"]), undefined);
  assert.equal(unmetNeed(provider, writer, ["text", "tools", "vision"]), "model_lacks_vision");
  assert.equal(unmetNeed(provider, drawer, []), undefined);
});

test("thinking, instant and memory ask for text and tools; vision and guard for text", () => {
  const noTools = model({ catalog: { text: true, tools: false } });
  for (const category of ["thinking", "instant", "memory"] as const) {
    assert.equal(unmetForCategory(provider, noTools, category), "model_lacks_tools");
    assert.equal(unmetForCategory(provider, drawer, category), "model_lacks_text");
  }
  assert.equal(unmetForCategory(provider, noTools, "guard"), undefined);
  // Seeing pictures is not enough: the answer is text.
  assert.equal(unmetForCategory(provider, drawer, "vision"), "model_lacks_text");
});

test("an unknown capability never rules a model out", () => {
  for (const category of ["thinking", "instant", "memory", "vision", "guard"] as const)
    assert.equal(unmetForCategory(provider, model(), category), undefined);
  assert.equal(
    unmetForCategory(
      provider,
      // Kept as false when the two catalogs disagree.
      model({ catalog: { text: true, tools: false, conflicts: ["tools"] } }),
      "thinking",
    ),
    undefined,
  );
});

test("what a try showed counts over the catalogs", () => {
  assert.equal(
    unmetNeed(
      provider,
      model({
        tools: true,
        vision: true,
        catalog: { text: true, tools: false, vision: false },
      }),
      ["text", "tools", "vision"],
    ),
    undefined,
  );
  assert.equal(
    unmetNeed(provider, model({ tools: false, catalog: { tools: true } }), ["tools"]),
    "model_lacks_tools",
  );
});

test("a model added by hand is held to a try, not to the catalogs", () => {
  const manual = { manual: true as const };
  assert.equal(
    unmetNeed(provider, model({ catalog: { text: false } }, manual), ["text"]),
    undefined,
  );
  const tried = model({ tools: false }, manual);
  const reason = unmetNeed(provider, tried, ["tools"]);
  assert.equal(reason, "model_lacks_tools");
  assert.equal(listsModel(tried, reason), true);
  assert.equal(listsModel(model(), reason), false);
});

test("a model listed for other request kinds does not fit", () => {
  const embedding = model({}, { kinds: ["embeddings"] });
  assert.equal(unmetNeed(provider, embedding, ["text"]), "unsupported_category");
  assert.equal(unmetNeed({ supports: ["decisions"] }, model(), ["text"]), "unsupported_category");
  assert.equal(
    unmetForCategory({ supports: ["responses"] }, model(), "guard"),
    "unsupported_category",
  );
});

test("a vector model needs 1024 dimensions; one not checked yet stays listed", () => {
  const reason = (value: ProviderModel) => unmetForCategory(provider, value, "embedding");
  assert.equal(reason(model({ embeddingDimensions: 1024 })), undefined);
  assert.equal(reason(model({ embeddingDimensions: 3072 })), "embedding_dimensions");
  assert.equal(reason(writer), "unsupported_category");
  assert.equal(reason(drawer), "unsupported_category");
  assert.equal(reason(model()), "embedding_unverified");
  // models.dev lists the output of text-embedding-3-small as text.
  assert.equal(reason(model({ catalog: { text: true, tools: false } })), "embedding_unverified");
  assert.equal(listsModel(model(), "embedding_unverified"), true);
  assert.equal(listsModel(model(), "embedding_dimensions"), false);
});

test("a provider is offered only when it can serve every need", () => {
  assert.equal(servesNeeds(provider, ["text", "image"]), true);
  assert.equal(servesNeeds(provider, ["decision"]), false);
  assert.equal(servesNeeds({ supports: ["decisions"] }, ["text"]), false);
  assert.equal(servesNeeds({ supports: ["chat"] }, ["image"]), true);
  assert.equal(servesNeeds({ supports: ["decisions"] }, []), true);
});

test("every category has a rule", () => {
  for (const category of MODEL_CATEGORIES)
    assert.equal(unmetForCategory({ supports: [] }, model(), category), "unsupported_category");
});
