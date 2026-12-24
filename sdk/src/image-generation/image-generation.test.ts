import assert from "node:assert/strict";
import test from "node:test";
import { imageEditForm } from "./multipart";
import {
  canServeImage,
  ImageHttpError,
  ImageResponseError,
  ImageTranslateError,
  fromWire,
  pixelSize,
  toWire,
  IMAGE_ROUTING_OPTIONS,
  type ImageBytes,
  type ImageRequest,
} from "./index";
import type { ProviderModel, RequestKind } from "../model-provider";

const reference: ImageBytes = { mimeType: "image/png", base64: "AQID" };
const other: ImageBytes = { mimeType: "image/jpeg", base64: "BAUG" };
const dataUrl = "data:image/png;base64,AQID";
const model = "image-model";
const prompt = "A blue square";
const request: ImageRequest = { prompt };

test("images body has size and only the set optional fields", () => {
  assert.deepEqual(
    toWire(
      "images",
      model,
      {
        ...request,
        aspectRatio: "16:9",
        quality: "medium",
        n: 1,
        imageSize: "4K",
      },
      { references: "edits" },
    ),
    {
      kind: "images",
      path: "/images/generations",
      body: { model, prompt, size: "1536x1024", quality: "medium" },
    },
  );
  assert.deepEqual(toWire("images", model, request, { references: "none" }).body, {
    model,
    prompt,
  });
  assert.deepEqual(
    toWire(
      "images",
      model,
      { ...request, n: 2, background: "opaque", outputFormat: "png" },
      { references: "edits" },
    ).body,
    { model, prompt, n: 2, background: "opaque", output_format: "png" },
  );
});

test("input-references variant sends aspect_ratio and input_references, never size", () => {
  assert.deepEqual(
    toWire(
      "images",
      model,
      {
        ...request,
        aspectRatio: "1:1",
        references: [reference],
        quality: "medium",
        background: "opaque",
        outputFormat: "png",
      },
      { references: "input-references" },
    ),
    {
      kind: "images",
      path: "/images/generations",
      body: {
        model,
        prompt,
        aspect_ratio: "1:1",
        quality: "medium",
        background: "opaque",
        output_format: "png",
        input_references: [{ type: "image_url", image_url: { url: dataUrl } }],
      },
    },
  );
  assert.deepEqual(toWire("images", model, request, { references: "input-references" }).body, {
    model,
    prompt,
  });
});

test("edits variant with references becomes images.edit at /images/edits", () => {
  assert.deepEqual(
    toWire(
      "images",
      model,
      { ...request, references: [reference], aspectRatio: "9:16", n: 2 },
      { references: "edits" },
    ),
    {
      kind: "images.edit",
      path: "/images/edits",
      body: { model, prompt, images: [reference], size: "1024x1536", n: 2 },
    },
  );
});

test("chat body without references keeps string content and image_config", () => {
  assert.deepEqual(
    toWire(
      "chat",
      model,
      { ...request, aspectRatio: "16:9", imageSize: "2K" },
      { references: "edits" },
    ),
    {
      kind: "chat",
      path: "/chat/completions",
      body: {
        model,
        messages: [{ role: "user", content: prompt }],
        modalities: ["image", "text"],
        image_config: { aspect_ratio: "16:9", image_size: "2K" },
      },
    },
  );
  assert.deepEqual(toWire("chat", model, request, { references: "none" }).body, {
    model,
    messages: [{ role: "user", content: prompt }],
    modalities: ["image", "text"],
  });
  assert.deepEqual(
    toWire("chat", model, { ...request, references: [reference] }, { references: "edits" }).body,
    {
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      modalities: ["image", "text"],
    },
  );
});

test("responses-tool body forces the image_generation tool", () => {
  assert.deepEqual(
    toWire(
      "responses-tool",
      model,
      {
        ...request,
        references: [reference],
        aspectRatio: "4:3",
        quality: "medium",
        background: "opaque",
        outputFormat: "jpeg",
        imageSize: "1K",
      },
      { references: "edits", sizes: ["800x600", "600x800"] },
    ),
    {
      kind: "responses",
      path: "/responses",
      body: {
        model,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: prompt },
              { type: "input_image", image_url: dataUrl },
            ],
          },
        ],
        tools: [
          {
            type: "image_generation",
            size: "800x600",
            quality: "medium",
            background: "opaque",
            output_format: "jpeg",
          },
        ],
        tool_choice: { type: "image_generation" },
      },
    },
  );
  assert.deepEqual(toWire("responses-tool", model, request, { references: "none" }).body, {
    model,
    input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
    tools: [{ type: "image_generation" }],
    tool_choice: { type: "image_generation" },
  });
});

test("references on a none model throw model_cannot_use_references", () => {
  for (const api of ["images", "chat", "responses-tool"] as const) {
    assert.throws(
      () => toWire(api, model, { ...request, references: [reference] }, { references: "none" }),
      (error: unknown) =>
        error instanceof ImageTranslateError &&
        error.code === "model_cannot_use_references" &&
        error.retryable === false,
    );
  }
});

test("pixelSize picks the nearest allowed size for 16:9, 9:16, 4:3 and 1:1", () => {
  assert.equal(pixelSize("16:9"), "1536x1024");
  assert.equal(pixelSize("9:16"), "1024x1536");
  assert.equal(pixelSize("4:3"), "1536x1024");
  assert.equal(pixelSize("1:1"), "1024x1024");
  assert.equal(pixelSize("5:4"), "1536x1024");
  assert.equal(pixelSize("4:5"), "1024x1536");
  assert.equal(pixelSize(undefined), "1024x1024");
  assert.equal(pixelSize("16:9", ["800x800", "1600x900"]), "1600x900");
  assert.equal(pixelSize("9:16", []), "1024x1536");
  assert.equal(pixelSize("1:1", ["auto", "0x1"]), "1024x1024");
});

test("fromWire reads b64_json, data URLs, links and image_generation_call results", () => {
  const url = "https://example.test/image.png";
  const usage = { cost: 0.01 };
  assert.deepEqual(
    fromWire("images", {
      data: [{ b64_json: "AQID", revised_prompt: "revised" }, { url }],
      usage,
    }),
    { images: [{ base64: "AQID" }, { url }], revisedPrompt: "revised", usage },
  );
  assert.deepEqual(
    fromWire("chat", {
      choices: [
        {
          message: {
            content: "Done",
            images: [{ image_url: { url: dataUrl } }, { image_url: { url } }],
          },
        },
      ],
      usage,
    }),
    {
      images: [{ base64: "AQID", mimeType: "image/png" }, { url }],
      text: "Done",
      usage,
    },
  );
  assert.deepEqual(
    fromWire("responses-tool", {
      output: [
        { type: "message", content: [{ type: "output_text", text: "Done" }] },
        {
          type: "image_generation_call",
          result: "AQID",
          revised_prompt: "revised",
        },
      ],
      usage,
    }),
    {
      images: [{ base64: "AQID" }],
      text: "Done",
      revisedPrompt: "revised",
      usage,
    },
  );
});

test("fromWire keeps response error codes distinct", () => {
  for (const [payload, code] of [
    [{ choices: [{ message: {} }] }, "missing_images"],
    [{ choices: [{ message: { images: [{}] } }] }, "missing_image_url"],
    [
      {
        choices: [
          {
            message: {
              images: [{ image_url: { url: "data:image/png,broken" } }],
            },
          },
        ],
      },
      "invalid_data_url",
    ],
  ] as const) {
    assert.throws(
      () => fromWire("chat", payload),
      (error: unknown) =>
        error instanceof ImageResponseError && error.code === code && error.retryable === false,
    );
  }
  for (const api of ["images", "chat", "responses-tool"] as const) {
    assert.throws(() => fromWire(api, null), { code: "missing_images" });
  }
});

test("imageEditForm uses image[] for every reference", async () => {
  const result = await imageEditForm(
    toWire(
      "images",
      model,
      {
        ...request,
        references: [reference, other],
        aspectRatio: "1:1",
        n: 2,
        quality: "medium",
        outputFormat: "jpeg",
      },
      { references: "edits" },
    ).body,
  );
  assert.ok(result.body instanceof Uint8Array);
  assert.match(result.contentType, /^multipart\/form-data; boundary=/);
  const form = await new Response(new Uint8Array(result.body), {
    headers: { "content-type": result.contentType },
  }).formData();
  assert.equal(form.get("model"), model);
  assert.equal(form.get("prompt"), prompt);
  assert.equal(form.get("size"), "1024x1024");
  assert.equal(form.get("n"), "2");
  assert.equal(form.get("quality"), "medium");
  assert.equal(form.get("output_format"), "jpeg");
  assert.equal(form.has("background"), false);
  const files = form.getAll("image[]");
  assert.equal(files.length, 2);
  for (const [index, file] of files.entries()) {
    assert.ok(file instanceof File);
    assert.equal(file.name, index === 0 ? "image-0.png" : "image-1.jpeg");
    const expected = [reference, other][index]!;
    assert.equal(file.type, expected.mimeType);
    assert.equal(Buffer.from(await file.arrayBuffer()).toString("base64"), expected.base64);
  }
});

test("canServeImage accepts chat-only and native-only providers and ignores model.kinds", () => {
  const provider = (...supports: RequestKind[]) => ({ supports });
  const item = (...imageApis: NonNullable<ProviderModel["capabilities"]["imageApis"]>) => ({
    id: model,
    kinds: ["embeddings"] as const,
    capabilities: { imageApis },
  });
  assert.equal(canServeImage(provider("chat")), true);
  assert.equal(canServeImage(provider("image")), true);
  assert.equal(canServeImage(provider("responses")), true);
  assert.equal(canServeImage(provider("images.edit")), false);
  assert.equal(canServeImage(provider("chat"), item("chat")), true);
  assert.equal(canServeImage(provider("image"), item("native")), true);
  assert.equal(canServeImage(provider("responses"), item("responses-tool")), true);
  assert.equal(canServeImage(provider("chat", "images"), item("chat", "images")), true);
  assert.equal(canServeImage(provider("chat"), item("chat", "images")), false);
  assert.equal(canServeImage(provider("image", "chat"), item("native", "chat")), false);
  assert.equal(canServeImage(provider("chat"), item()), false);
  assert.equal(
    canServeImage(provider("chat"), {
      id: model,
      capabilities: { imageApis: "chat" as never },
    }),
    false,
  );
  assert.equal(
    canServeImage(provider("chat"), {
      id: model,
      capabilities: { imageApis: ["chat", "paint"] as never },
    }),
    false,
  );
  assert.equal(canServeImage(provider("chat"), { id: model, capabilities: {} }), false);
});

test("image HTTP errors preserve status, body and headers and forbid retries", () => {
  assert.deepEqual(IMAGE_ROUTING_OPTIONS, ["imageApi", "imageReferences"]);
  const headers = new Headers({ "retry-after": "10" });
  const error = new ImageHttpError(429, "limited", headers);
  assert.equal(error.status, 429);
  assert.equal(error.bodyText, "limited");
  assert.equal(error.headers.get("retry-after"), "10");
  assert.equal(error.retryable, false);
});
