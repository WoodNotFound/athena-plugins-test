import assert from "node:assert/strict";
import test from "node:test";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createMoonshotAI } from "@ai-sdk/moonshotai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";
import { TOOL_IMAGE_LABEL } from "@phi-ai/athena-plugin-sdk/request-images";

import { readRequest } from "../../test-support/requests";
import { encodeState, type ProviderState } from "./provider-state";
import { toCallOptions } from "./request";
import type { VendorRules } from "./rules";

const everything: VendorRules = {
  toolChoice: "any",
  structuredOutput: "schema",
  sampling: true,
  images: true,
  files: true,
  strictTools: true,
};

type Context = Parameters<typeof toCallOptions>[1];

function convert(
  body: Record<string, unknown>,
  rules: Partial<VendorRules> = {},
  context: Partial<Context> = {},
) {
  return toCallOptions(body, {
    rules: { ...everything, ...rules },
    headers: new Headers(),
    signal: new AbortController().signal,
    supportedUrls: {},
    ...context,
  });
}

const promptOf = (input: unknown, rules?: Partial<VendorRules>) =>
  convert({ input }, rules).options.prompt;

function refuses(code: ConvertError["code"], run: () => unknown, message?: string) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof ConvertError, String(error));
    assert.equal(error.code, code);
    if (message) assert.equal(error.message, message);
    assert.doesNotMatch(error.message, /SECRET/);
    return true;
  });
}

const PNG = "iVBORw0KGgo=";
const go = { role: "user", content: "go" };
const user = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});
const reasoning = (state: ProviderState) => ({
  type: "reasoning",
  summary: [],
  encrypted_content: encodeState(state),
});
const answer = (text: string, id = "msg_1") => ({
  type: "message",
  id,
  role: "assistant",
  content: [{ type: "output_text", text }],
});
const call = (id: string, args = "{}", name = "read") => ({
  type: "function_call",
  call_id: id,
  name,
  arguments: args,
});
const output = (id: string, value: unknown = `result ${id}`) => ({
  type: "function_call_output",
  call_id: id,
  output: value,
});
const callPart = (id: string, input: unknown = {}, providerOptions?: object) => ({
  type: "tool-call",
  toolCallId: id,
  toolName: "read",
  input,
  ...(providerOptions && { providerOptions }),
});
const results = (...ids: string[]) => ({
  role: "tool",
  content: ids.map((id) => ({
    type: "tool-result",
    toolCallId: id,
    toolName: "read",
    output: { type: "text", value: `result ${id}` },
  })),
});
const tool = {
  type: "function",
  name: "read",
  description: "Read a page",
  strict: true,
  parameters: { type: "object", properties: { url: { type: "string" } } },
};

// Input items

test("a string input is one user message", () => {
  assert.deepEqual(promptOf("hello"), [user("hello")]);
  assert.deepEqual(promptOf(["a", { type: "input_text", text: "b" }]), [user("a"), user("b")]);
});

test("a message may leave out its type and write its content as a string", () => {
  assert.deepEqual(
    promptOf([
      { role: "system", content: "S" },
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: [{ type: "input_text", text: "three" }] },
    ]),
    [
      { role: "system", content: "S" },
      user("one"),
      { role: "assistant", content: [{ type: "text", text: "two" }] },
      user("three"),
    ],
  );
});

test("only the system messages at the start stay system messages", () => {
  const { options } = convert({
    instructions: "I",
    input: [
      { role: "system", content: [{ type: "input_text", text: "S" }] },
      { type: "message", role: "developer", content: "D" },
      go,
      answer("ok"),
      { type: "message", role: "developer", content: "wrap up" },
    ],
  });
  assert.deepEqual(options.prompt, [
    { role: "system", content: "I" },
    { role: "system", content: "S" },
    { role: "system", content: "D" },
    user("go"),
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    user("wrap up"),
  ]);
});

test("a conversation the assistant or nobody started gets a user message first", () => {
  assert.deepEqual(
    promptOf([{ role: "system", content: "S" }, answer("hi"), go]).map((message) => message.role),
    ["system", "user", "assistant", "user"],
  );
  assert.deepEqual(
    promptOf([{ role: "system", content: "S" }]).map(({ role }) => role),
    ["system", "user"],
  );
});

test("text no vendor accepts, empty or only spaces, is left out", () => {
  assert.deepEqual(
    promptOf([
      { role: "user", content: "" },
      {
        role: "user",
        content: [
          { type: "input_text", text: "go" },
          { type: "input_text", text: " " },
        ],
      },
      answer("\n\n"),
      call("c1"),
      output("c1"),
    ]),
    [user("go"), { role: "assistant", content: [callPart("c1")] }, results("c1")],
  );
});

test("a message without text does not split the assistant's turn", () => {
  for (const content of ["", " ", [], [{ type: "input_text", text: "\n" }]])
    assert.deepEqual(
      promptOf([
        go,
        answer("checking"),
        { role: "user", content },
        call("c1"),
        { role: "developer", content },
        call("c2"),
        output("c1"),
        output("c2"),
      ]).slice(1),
      [
        {
          role: "assistant",
          content: [{ type: "text", text: "checking" }, callPart("c1"), callPart("c2")],
        },
        results("c1", "c2"),
      ],
    );
});

test("texts are kept apart for a vendor whose SDK joins them", () => {
  const signed = { google: { thoughtSignature: "s" } };
  const input = [
    {
      role: "user",
      content: [
        { type: "input_text", text: "one" },
        { type: "input_text", text: "two" },
      ],
    },
    answer("Hello."),
    {
      ...answer("", "msg_2"),
      content: [
        { type: "output_text", text: "Another note." },
        { type: "output_text", text: "And more." },
      ],
    },
    call("c1"),
    answer("Pieces, signed", "msg_3"),
    answer("Last", "msg_4"),
    reasoning({
      texts: {
        msg_3: [{ length: 3 }, { length: 4 }, { length: 7, metadata: signed }],
      },
    }),
    output("c1"),
  ];
  const texts = (rules: Partial<VendorRules>) =>
    promptOf(input, rules)
      .slice(0, 2)
      .map(({ content }) =>
        (content as Array<{ type: string; text: string }>)
          .filter(({ type }) => type === "text")
          .map(({ text }) => text),
      );
  assert.deepEqual(texts({ separateTexts: true }), [
    ["one", "\n\ntwo"],
    [
      "Hello.",
      "\n\nAnother note.",
      "\n\nAnd more.",
      // One text in three pieces, the last of them signed.
      "\n\nPie",
      "ces,",
      " signed",
      // What stands beside a signed text stays as it was.
      "Last",
    ],
  ]);
  assert.deepEqual(texts({}), [
    ["one", "two"],
    ["Hello.", "Another note.", "And more.", "Pie", "ces,", " signed", "Last"],
  ]);
});

test("an image becomes a file part", () => {
  assert.deepEqual(
    promptOf([
      {
        role: "user",
        content: [{ type: "input_image", image_url: `data:image/png;base64,${PNG}` }],
      },
    ]),
    [
      {
        role: "user",
        content: [
          {
            type: "file",
            mediaType: "image/png",
            data: { type: "data", data: PNG },
          },
        ],
      },
    ],
  );
});

const AVIF = `data:image/avif;base64,${PNG}`;
const image = (image_url: unknown) => ({ type: "input_image", image_url });
const imageNote = {
  type: "text",
  text: "[An image was not sent to the model.]",
};

test("a picture just sent that the model cannot see is refused, an old one is not", () => {
  const png = `data:image/png;base64,${PNG}`;
  const anyImage = { "image/*": [/^https:/] };
  const pngOnly = { imageTypes: ["image/png"] };
  const address = "the model cannot load an image from this address";
  const type = "the model does not accept images of this type";
  const broken = "an image must be a base64 data URL or an https URL";
  const cases: Array<[string, unknown, Partial<VendorRules>?, Context["supportedUrls"]?]> = [
    ["the model does not accept images", png, { images: false }],
    [broken, undefined],
    [broken, "data:image/png;base64,SECRET!"],
    [broken, "data:image/png;base64,"],
    [broken, "data:application/pdf;base64,SECRET"],
    [broken, "http://example.com/SECRET.png"],
    [broken, "SECRET"],
    [address, "https://example.com/SECRET.png"],
    [address, "https://example.com/SECRET", {}, { "image/*": [/^gs:/] }],
    [address, "https://example.com/SECRET", {}, { "image/png": [/^https:/] }],
    [type, AVIF, pngOnly],
    // Without its subtype an SDK has to guess, and throws when it cannot.
    [type, `data:image/*;base64,${PNG}`],
    [type, "https://example.com/SECRET.gif", pngOnly, anyImage],
    [type, "https://example.com/SECRET", pngOnly, anyImage],
  ];
  for (const [message, url, rules, supportedUrls = {}] of cases) {
    const sent = {
      role: "user",
      content: [{ type: "input_text", text: "look" }, image(url)],
    };
    const send = (...input: unknown[]) => convert({ input }, rules, { supportedUrls });
    refuses("invalid_request", () => send(sent), message);
    // It is still what the person said last while the model works on it.
    refuses("invalid_request", () => send(sent, call("c1"), output("c1")), message);
    refuses("invalid_request", () => send(sent, { role: "developer", content: "hurry" }), message);
    // Refusing it now would fail every later turn. The second history is a
    // turn that failed, and the person trying again.
    for (const later of [[answer("ok"), go], [go]]) {
      const { options, downgraded } = send(sent, ...later);
      assert.deepEqual(options.prompt[0]!.content, [{ type: "text", text: "look" }, imageNote]);
      assert.deepEqual(downgraded, ["input_image"]);
    }
  }
});

test("a picture sent apart from its words counts as just sent", () => {
  const pngOnly = { imageTypes: ["image/png"] };
  refuses("invalid_request", () => convert(readRequest("picture-apart"), pngOnly));
  assert.deepEqual(
    convert(readRequest("picture-apart-answered"), pngOnly).options.prompt[1]!.content,
    [imageNote],
  );
});

test("words after a tool's result are what the person said last", () => {
  const run = [answer("ok"), call("c1"), output("c1")];
  const label = { type: "input_text", text: `${TOOL_IMAGE_LABEL} c1:` };
  const seen = { role: "user", content: [label, image(AVIF)] };
  for (const later of [
    [...run, "next"],
    [...run, "next", "retry"],
    // The pictures of the result, then the person.
    [...run, seen, "next"],
  ]) {
    const prompt = promptOf(
      [
        {
          role: "user",
          content: [{ type: "input_text", text: "look" }, image(AVIF)],
        },
        ...later,
      ],
      { imageTypes: ["image/png"] },
    );
    assert.deepEqual(prompt[0]!.content, [{ type: "text", text: "look" }, imageNote]);
  }
});

test("a tool's picture the model cannot see never ends the run", () => {
  const picture = [image(AVIF)];
  const label = `${TOOL_IMAGE_LABEL} c1:`;
  for (const rules of [{ imageTypes: ["image/png"] }, { images: false }]) {
    const { options, downgraded } = convert(
      {
        input: [
          go,
          call("c1"),
          output("c1", [{ type: "input_text", text: "one" }, ...picture]),
          // Where Athena puts the pictures of a result.
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: label }, ...picture],
          },
        ],
      },
      rules,
    );
    assert.deepEqual(options.prompt.slice(3), [
      {
        role: "user",
        content: [{ type: "text", text: "Returned by tool call c1:" }, imageNote],
      },
      { role: "user", content: [{ type: "text", text: label }, imageNote] },
    ]);
    assert.deepEqual(downgraded, ["input_image"]);
  }
});

test("a picture sent without words after a task was started is refused, not lost", () => {
  const { input } = readRequest("picture-after-task");
  assert.deepEqual(
    input.map((item: { type?: string; role?: string }) => item.type ?? item.role),
    ["user", "function_call", "function_call_output", "user", "user"],
  );
  refuses("invalid_request", () => promptOf(input, { imageTypes: ["image/png"] }));
});

test("an image's type and data are written the way every SDK reads them", () => {
  const [first] = promptOf([
    {
      role: "user",
      content: [
        {
          type: "input_image",
          image_url: `data:image/JPG;base64,${PNG.slice(0, 4)}\r\n ${PNG.slice(4)}\n`,
        },
      ],
    },
  ]);
  assert.deepEqual(first!.content, [
    {
      type: "file",
      mediaType: "image/jpeg",
      data: { type: "data", data: PNG },
    },
  ]);
});

test("an image goes out when the vendor takes its type", () => {
  const send = (
    url: string,
    imageTypes?: string[],
    supportedUrls: Record<string, RegExp[]> = {},
  ) => {
    const { options } = convert(
      { input: [{ role: "user", content: [image(url)] }] },
      { ...(imageTypes && { imageTypes }) },
      { supportedUrls },
    );
    return (options.prompt[0]!.content[0] as { type: string }).type;
  };
  const types = ["image/png", "image/jpeg"];
  const anyImage = { "image/*": [/^https:/] };
  assert.equal(send(`data:image/jpg;base64,${PNG}`, types), "file");
  assert.equal(send(AVIF), "file");
  assert.equal(send("https://example.com/a.jpg", types, anyImage), "file");
  assert.equal(send("https://example.com/a", undefined, anyImage), "file");
});

test("an https image goes out only when the model loads it itself", () => {
  const send = (url: string, supportedUrls: Record<string, RegExp[]>) =>
    convert(
      {
        input: [{ role: "user", content: [{ type: "input_image", image_url: url }] }],
      },
      {},
      { supportedUrls },
    ).options.prompt[0]!.content[0];
  assert.deepEqual(send("https://example.com/a.PNG?x=1", { "image/png": [/^https:/] }), {
    type: "file",
    mediaType: "image/png",
    data: { type: "url", url: new URL("https://example.com/a.PNG?x=1") },
  });
  assert.deepEqual(send("https://example.com/a", { "image/*": [/^https:/] }), {
    type: "file",
    mediaType: "image/*",
    data: { type: "url", url: new URL("https://example.com/a") },
  });
});

test("PDF and text files become file parts", () => {
  const files = (file_data: string) =>
    promptOf([
      {
        role: "user",
        content: [{ type: "input_file", file_data, filename: "a" }],
      },
    ])[0]!.content[0];
  assert.deepEqual(files("data:application/pdf;base64,JVBERg=="), {
    type: "file",
    mediaType: "application/pdf",
    filename: "a",
    data: { type: "data", data: "JVBERg==" },
  });
  for (const url of [
    "data:text/markdown;charset=utf-8;base64,IyBoaQ==",
    "data:text/plain,%23%20hi",
  ])
    assert.deepEqual(files(url), {
      type: "file",
      mediaType: "text/plain",
      filename: "a",
      data: { type: "data", data: "IyBoaQ==" },
    });
});

test("a file the model cannot read becomes a note and the conversation goes on", () => {
  const send = (part: object, rules?: Partial<VendorRules>) =>
    convert({ input: [{ role: "user", content: [{ type: "input_file", ...part }] }] }, rules);
  for (const result of [
    send(
      { filename: "a.pdf", file_data: "data:application/pdf;base64,JVBERg==" },
      { files: false },
    ),
    send({ filename: "a.pdf", file_data: "data:audio/ogg;base64,AAAA" }),
    send({ filename: "a.pdf", file_data: "data:application/pdf;base64,!" }),
    send({ filename: "a.pdf", file_url: "https://example.com/a.pdf" }),
    send({ filename: "a.pdf", file_id: "file_1" }),
  ]) {
    assert.deepEqual(result.options.prompt, [
      user("[The attached file a.pdf was not sent to the model.]"),
    ]);
    assert.deepEqual(result.downgraded, ["input_file"]);
  }
  assert.deepEqual(send({}, { files: false }).options.prompt, [
    user("[An attached file was not sent to the model.]"),
  ]);
});

test("content and items of an unknown kind do not break the conversation", () => {
  const { options, downgraded } = convert({
    input: [
      { role: "user", content: [{ type: "input_audio", data: "SECRET" }] },
      { type: "web_search_call", id: "ws_1" },
      answer("ok"),
      go,
    ],
  });
  assert.deepEqual(options.prompt, [
    user("[A part of this message was not sent to the model.]"),
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    user("go"),
  ]);
  assert.deepEqual(downgraded.toSorted(), ["input_content", "input_item"]);
});

// Assistant turns

test("one turn's items become one assistant message in their order", () => {
  assert.deepEqual(
    promptOf([
      go,
      {
        type: "reasoning",
        summary: [
          { type: "summary_text", text: "T1" },
          { type: "summary_text", text: "T2" },
        ],
      },
      answer("checking"),
      call("c1", '{"url":"a"}'),
      call("c2"),
      output("c2"),
      output("c1"),
      answer("done"),
    ]),
    [
      user("go"),
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "T1\nT2" },
          { type: "text", text: "checking" },
          callPart("c1", { url: "a" }),
          callPart("c2"),
        ],
      },
      results("c1", "c2"),
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ],
  );
});

test("a signature returns to the thinking, the answer and the call it came with", () => {
  const signed = (thoughtSignature: string) => ({
    google: { thoughtSignature },
  });
  assert.deepEqual(
    promptOf([
      go,
      reasoning({
        reasoning: [
          { text: "T1", metadata: signed("a") },
          { text: "", metadata: signed("b") },
        ],
      }),
      answer("Hello, world"),
      call("c1"),
      call("c2"),
      // Written after what it describes: only then is every signature known.
      reasoning({
        toolCalls: { c1: signed("c") },
        texts: {
          msg_1: [
            { length: 5 },
            { length: 7, metadata: signed("d") },
            { length: 0, metadata: signed("e") },
          ],
        },
      }),
      output("c1"),
      output("c2"),
    ])[1],
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "T1", providerOptions: signed("a") },
        { type: "reasoning", text: "", providerOptions: signed("b") },
        { type: "text", text: "Hello" },
        { type: "text", text: ", world", providerOptions: signed("d") },
        { type: "text", text: "", providerOptions: signed("e") },
        callPart("c1", {}, signed("c")),
        callPart("c2"),
      ],
    },
  );
});

test("text that no longer has its length stays whole and loses its signatures", () => {
  const { options, downgraded } = convert({
    input: [
      go,
      answer("shortened"),
      reasoning({
        texts: { msg_1: [{ length: 99, metadata: { google: { a: 1 } } }] },
      }),
    ],
  });
  assert.deepEqual(downgraded, ["reasoning"]);
  assert.deepEqual(options.prompt[1], {
    role: "assistant",
    content: [{ type: "text", text: "shortened" }],
  });
});

test("a signature for a call or text that is not in the turn is named", () => {
  const metadata = { google: { thoughtSignature: "s" } };
  const states: ProviderState[] = [
    { toolCalls: { c9: metadata } },
    { texts: { msg_9: [{ length: 2, metadata }] } },
    // Present, but in the turn before.
    { toolCalls: { c1: metadata } },
  ];
  for (const state of states) {
    const { options, downgraded } = convert({
      input: [
        go,
        call("c1"),
        output("c1"),
        reasoning(state),
        answer("ok"),
        call("c2"),
        output("c2"),
      ],
    });
    assert.deepEqual(downgraded, ["reasoning"]);
    assert.deepEqual(options.prompt[3], {
      role: "assistant",
      content: [{ type: "text", text: "ok" }, callPart("c2")],
    });
  }
});

test("a turn that calls tools gets the vendor's stand-in for lost reasoning", () => {
  const input = [
    go,
    answer("checking"),
    call("c1"),
    output("c1"),
    { type: "reasoning", summary: [{ type: "summary_text", text: "T" }] },
    call("c2"),
    output("c2"),
    reasoning({ reasoning: [{ text: "" }] }),
    call("c3"),
    output("c3"),
    answer("done"),
  ];
  const thoughts = (rules: Partial<VendorRules>) =>
    promptOf(input, rules)
      .filter(({ role }) => role === "assistant")
      .map(({ content }) =>
        (content as Array<{ type: string; text: string }>)
          .filter(({ type }) => type === "reasoning")
          .map(({ text }) => text)
          .join(""),
      );
  assert.deepEqual(thoughts({}), ["", "T", "", ""]);
  assert.deepEqual(thoughts({ missingReasoning: " " }), [" ", "T", " ", ""]);
  // Ahead of the text, where a model thinks.
  assert.deepEqual(promptOf(input, { missingReasoning: " " })[1], {
    role: "assistant",
    content: [{ type: "reasoning", text: " " }, { type: "text", text: "checking" }, callPart("c1")],
  });
});

test("reasoning that cannot be read back is left out", () => {
  const { options, downgraded } = convert({
    input: [
      go,
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "SECRET" }],
        encrypted_content: "gAAAAAB",
      },
      answer("ok"),
    ],
  });
  assert.deepEqual(options.prompt, [
    user("go"),
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ]);
  assert.deepEqual(downgraded, ["reasoning"]);
});

test("a turn that holds only reasoning is left out", () => {
  const state = {
    reasoning: [{ text: "T", metadata: { anthropic: { signature: "s" } } }],
  };
  assert.deepEqual(
    promptOf([go, reasoning(state), answer(""), { role: "user", content: "stop" }]),
    [user("go"), user("stop")],
  );
});

test("call ids are looked up as data, whatever they are named", () => {
  const prompt = promptOf([
    go,
    call("constructor"),
    reasoning({ toolCalls: {}, texts: {} }),
    output("constructor"),
  ]);
  assert.deepEqual(prompt.slice(1), [
    { role: "assistant", content: [callPart("constructor")] },
    results("constructor"),
  ]);
});

test("arguments that are not a JSON object become an empty one", () => {
  for (const args of ['{"url":', "", "[1]", '"a"', "null"]) {
    const { options, downgraded } = convert({
      input: [go, call("c1", args), output("c1")],
    });
    assert.deepEqual(options.prompt[1]!.content, [callPart("c1")]);
    assert.deepEqual(downgraded, args ? ["function_call.arguments"] : []);
  }
});

// Pairing

test("a result directly follows its call, whatever was between them", () => {
  assert.deepEqual(
    promptOf([
      go,
      call("c1"),
      { role: "developer", content: "hurry" },
      call("c2"),
      output("c2"),
      output("c1"),
    ]),
    [
      user("go"),
      { role: "assistant", content: [callPart("c1")] },
      results("c1"),
      user("hurry"),
      { role: "assistant", content: [callPart("c2")] },
      results("c2"),
    ],
  );
});

test("a call that never got a result says so", () => {
  const { options, downgraded } = convert({
    input: [go, call("c1"), call("c2"), output("c2"), go, call("c3")],
  });
  const unknown = (id: string) => ({
    ...results(id).content[0],
    output: {
      type: "text",
      value: "No result was recorded; the outcome is unknown.",
    },
  });
  assert.deepEqual(options.prompt, [
    user("go"),
    { role: "assistant", content: [callPart("c1"), callPart("c2")] },
    { role: "tool", content: [unknown("c1"), results("c2").content[0]] },
    user("go"),
    { role: "assistant", content: [callPart("c3")] },
    { role: "tool", content: [unknown("c3")] },
  ]);
  assert.deepEqual(downgraded, ["function_call"]);
});

test("a call without a name is left out with its result", () => {
  assert.deepEqual(
    promptOf([go, call("c1", "{}", ""), call("c2"), output("c1"), output("c2")]).slice(1),
    [{ role: "assistant", content: [callPart("c2")] }, results("c2")],
  );
});

test("a second result for one call replaces the first", () => {
  assert.deepEqual(
    promptOf([go, call("c1"), output("c1", "early"), answer("ok"), output("c1")])[2],
    results("c1"),
  );
});

test("a result without its call is left out", () => {
  const { options, downgraded } = convert({
    input: [go, answer("one"), output("c9"), answer("two"), go],
  });
  assert.deepEqual(options.prompt, [
    user("go"),
    {
      role: "assistant",
      content: [
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ],
    },
    user("go"),
  ]);
  assert.deepEqual(downgraded, ["function_call_output"]);
});

test("a call id used again gets its own name, signature and result", () => {
  const signed = (s: string) => ({ google: { thoughtSignature: s } });
  assert.deepEqual(
    promptOf([
      go,
      call("c1"),
      reasoning({ toolCalls: { c1: signed("a") } }),
      output("c1", "first"),
      call("c1"),
      reasoning({ toolCalls: { c1: signed("b") } }),
      output("c1", "second"),
    ]).slice(1),
    [
      { role: "assistant", content: [callPart("c1", {}, signed("a"))] },
      {
        role: "tool",
        content: [
          {
            ...results("c1").content[0],
            output: { type: "text", value: "first" },
          },
        ],
      },
      { role: "assistant", content: [callPart("c1_2", {}, signed("b"))] },
      {
        role: "tool",
        content: [
          {
            ...results("c1_2").content[0],
            output: { type: "text", value: "second" },
          },
        ],
      },
    ],
  );
});

/** Each call's id as sent; checks that its result carries the same one. */
function sentIds(input: unknown, toolCallIds?: RegExp): string[] {
  const parts = promptOf(input, { ...(toolCallIds && { toolCallIds }) })
    .filter(({ role }) => role === "assistant" || role === "tool")
    .flatMap(({ content }) => content as Array<{ type: string; toolCallId: string }>);
  const idsOf = (type: string) =>
    parts.filter((part) => part.type === type).map((part) => part.toolCallId);
  assert.deepEqual(idsOf("tool-result"), idsOf("tool-call"));
  return idsOf("tool-call");
}

test("a call id the vendor refuses is rewritten the same way every time", () => {
  const claude = /^[a-zA-Z0-9_-]{1,64}$/;
  const turns = (...ids: string[]) => [go, ...ids.flatMap((id) => [call(id), output(id)])];
  const kimi = "functions.read:0";
  const long = "a".repeat(64);
  const ids = [kimi, "call_1", "functions_read_0", "functions:read.0", long];
  const sent = sentIds(turns(...ids, kimi, long), claude);
  for (const id of sent) assert.match(id, claude);
  assert.equal(new Set(sent).size, sent.length);
  assert.deepEqual([sent[1], sent[2], sent[4]], [ids[1], ids[2], ids[4]]);
  // From the id alone: neither its place nor its neighbours matter.
  assert.deepEqual(sentIds(turns("x:1", kimi), claude)[1], sent[0]);

  const mistral = /^[a-zA-Z0-9]{9}$/;
  const short = sentIds(turns(...ids, "abcdefghi", kimi), mistral);
  for (const id of short) assert.match(id, mistral);
  assert.equal(new Set(short).size, short.length);
  assert.equal(short[5], "abcdefghi");

  assert.deepEqual(sentIds(turns(kimi, kimi)), [kimi, `${kimi}_2`]);
});

test("a signature is found by the call's own id, not the rewritten one", () => {
  const signed = { google: { thoughtSignature: "s" } };
  const [, turn] = promptOf(
    [go, call("a:1"), reasoning({ toolCalls: { "a:1": signed } }), output("a:1")],
    { toolCallIds: /^\w+$/ },
  );
  const [part] = turn!.content as Array<{
    type: string;
    toolCallId: string;
    providerOptions: object;
  }>;
  assert.match(part!.toolCallId, /^\w+$/);
  assert.deepEqual(part!.providerOptions, signed);
});

test("a tool name the vendor refuses is sent under a safe one", () => {
  const limit = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
  const names = (used: string[], offered: string[] = [], toolNames?: RegExp) => {
    const { options, downgraded } = convert(
      {
        tools: offered.map((name) => ({ ...tool, name })),
        input: [
          go,
          ...used.flatMap((name, index) => [call(`c${index}`, "{}", name), output(`c${index}`)]),
        ],
      },
      { ...(toolNames && { toolNames }) },
    );
    const sent = (type: string) =>
      options.prompt
        .flatMap(({ content }) => content as Array<{ type: string; toolName: string }>)
        .filter((part) => part.type === type)
        .map((part) => part.toolName);
    assert.deepEqual(sent("tool-result"), sent("tool-call"));
    assert.deepEqual(options.tools?.map(({ name }) => name) ?? [], offered);
    return { sent: sent("tool-call"), downgraded };
  };
  const invented = ["functions.read", "functions:read", "7up", "读", `${"a".repeat(64)}b`];
  const { sent, downgraded } = names([...invented, "read"], ["read"], limit);
  for (const name of sent) assert.match(name, limit);
  assert.equal(new Set(sent).size, sent.length);
  assert.equal(sent.at(-1), "read");
  // The model can still tell what it asked for.
  assert.match(sent[0]!, /^functions_read_/);
  assert.deepEqual(downgraded, ["function_call.name"]);

  // From the name alone, unless a tool already has the name.
  const [safe] = names(["functions.read"], [], limit).sent;
  assert.equal(safe, sent[0]);
  const [other] = names(["functions.read"], [safe!], limit).sent;
  assert.match(other!, limit);
  assert.notEqual(other, safe);

  // A tool of this request keeps its name, whatever the vendor says to it.
  assert.deepEqual(names(["a.b"], ["a.b"], limit).sent, ["a.b"]);
  assert.deepEqual(names(invented), { sent: invented, downgraded: [] });
});

test("an id used in every step does not slow the conversation down", () => {
  const steps = 20_000;
  const started = performance.now();
  const ids = sentIds([
    go,
    ...Array.from({ length: steps }, () => [call("c1"), output("c1")]).flat(),
  ]);
  assert.equal(ids.at(-1), `c1_${steps}`);
  // Counting up from the start for each one takes far longer than this.
  assert.ok(performance.now() - started < 2_000);
});

test("a result's text stays text and its images follow in a user message", () => {
  assert.deepEqual(
    promptOf([
      go,
      call("c1"),
      call("c2"),
      output("c1", [
        { type: "input_text", text: "one" },
        { type: "input_image", image_url: `data:image/png;base64,${PNG}` },
        { type: "input_text", text: "two" },
      ]),
      output("c2"),
    ]).slice(2),
    [
      {
        role: "tool",
        content: [
          {
            ...results("c1").content[0],
            output: { type: "text", value: "one\ntwo" },
          },
          results("c2").content[0],
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Returned by tool call c1:" },
          {
            type: "file",
            mediaType: "image/png",
            data: { type: "data", data: PNG },
          },
        ],
      },
    ],
  );
});

test("a longer conversation starts with the same messages as before", () => {
  // Vendors cache by prefix, and Claude ties its thinking to what came before.
  const signed = { anthropic: { signature: "s" } };
  const earlier = [
    { role: "system", content: "S" },
    answer("Good morning"),
    go,
    reasoning({ reasoning: [{ text: "T", metadata: signed }] }),
    call("c1"),
    output("c1"),
  ];
  const later = [
    ...earlier,
    { role: "developer", content: "hurry" },
    call("c1"),
    output("c1"),
    answer("done"),
    go,
  ];
  const before = promptOf(earlier);
  assert.deepEqual(promptOf(later).slice(0, before.length), before);
});

// Options

test("the request's settings reach the call", () => {
  const signal = new AbortController().signal;
  const { options, stream, downgraded } = convert(
    {
      input: "hi",
      stream: true,
      reasoning: { effort: "high", summary: "auto" },
      max_output_tokens: 100,
      temperature: 0,
      top_p: 0.5,
      tools: [tool, { type: "function", name: "now", parameters: null }],
      tool_choice: { type: "function", name: "read" },
      prompt_cache_key: "k",
      store: false,
      include: ["reasoning.encrypted_content"],
    },
    { providerOptions: { xai: { store: false } } },
    {
      signal,
      maxOutputTokens: 5,
      headers: new Headers({
        "accept-language": "en",
        authorization: "Bearer SECRET",
        "content-type": "text/plain",
        "content-length": "3",
      }),
    },
  );
  assert.equal(stream, true);
  assert.deepEqual(downgraded, []);
  assert.deepEqual(options, {
    prompt: [user("hi")],
    abortSignal: signal,
    headers: { "accept-language": "en" },
    maxOutputTokens: 100,
    reasoning: "high",
    temperature: 0,
    topP: 0.5,
    tools: [
      {
        type: "function",
        name: "read",
        description: "Read a page",
        inputSchema: tool.parameters,
        strict: true,
      },
      {
        type: "function",
        name: "now",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    toolChoice: { type: "tool", toolName: "read" },
    providerOptions: { xai: { store: false } },
  });
});

test("what the request leaves out is not sent", () => {
  const { options, stream } = convert(
    { input: "hi", tools: [], tool_choice: "auto", temperature: null },
    {},
    { maxOutputTokens: 64 },
  );
  assert.equal(stream, false);
  assert.deepEqual(Object.keys(options).sort(), [
    "abortSignal",
    "headers",
    "maxOutputTokens",
    "prompt",
  ]);
  assert.equal(options.maxOutputTokens, 64);
});

test("settings the vendor lacks are dropped and named", () => {
  const { options, downgraded } = convert(
    {
      input: "hi",
      temperature: 1,
      top_p: 1,
      reasoning: { effort: "ultra" },
      tools: [tool],
      tool_choice: "required",
      parallel_tool_calls: false,
    },
    { sampling: false, strictTools: false, toolChoice: "auto" },
  );
  assert.deepEqual(options.toolChoice, { type: "auto" });
  assert.equal("strict" in options.tools![0]!, false);
  for (const name of ["temperature", "topP", "reasoning"])
    assert.equal(name in options, false, name);
  assert.deepEqual(downgraded.toSorted(), [
    "parallel_tool_calls",
    "reasoning.effort",
    "temperature",
    "tool_choice",
    "tools.strict",
    "top_p",
  ]);
});

test("tool_choice keeps its meaning where the vendor has it", () => {
  const choose = (tool_choice: unknown, toolChoice: "any" | "auto") =>
    convert({ input: "hi", tools: [tool], tool_choice }, { toolChoice }).options.toolChoice;
  assert.deepEqual(choose("required", "any"), { type: "required" });
  assert.deepEqual(choose("none", "auto"), { type: "none" });
  assert.deepEqual(choose("auto", "auto"), { type: "auto" });
  assert.deepEqual(choose({ type: "function", name: "read" }, "auto"), {
    type: "auto",
  });
});

const schema = { type: "object", properties: { ok: { type: "boolean" } } };
const jsonSchema = {
  format: { type: "json_schema", name: "verdict", strict: true, schema },
};

test("structured output is asked for the way the vendor supports", () => {
  const ask = (text: unknown, structuredOutput: VendorRules["structuredOutput"]) => {
    const { options, downgraded } = convert(
      {
        instructions: "first",
        input: [{ role: "system", content: "last" }, go],
        text,
      },
      { structuredOutput },
    );
    return {
      format: options.responseFormat,
      prompt: options.prompt,
      downgraded,
    };
  };
  assert.deepEqual(ask(jsonSchema, "schema"), {
    format: { type: "json", name: "verdict", schema },
    prompt: [{ role: "system", content: "first" }, { role: "system", content: "last" }, user("go")],
    downgraded: [],
  });
  assert.deepEqual(ask({ format: { type: "json_object" } }, "json-object"), {
    format: { type: "json" },
    prompt: ask(undefined, "schema").prompt,
    downgraded: [],
  });
  assert.equal(ask({ format: { type: "text" } }, "none").format, undefined);

  const object = ask(jsonSchema, "json-object");
  assert.deepEqual(object.format, { type: "json" });
  assert.deepEqual(object.prompt[0], { role: "system", content: "first" });
  assert.match(String(object.prompt[1]!.content), /^last\n\n.*JSON/s);
  assert.ok(String(object.prompt[1]!.content).includes(JSON.stringify(schema)));
  assert.deepEqual(object.downgraded, ["text.format"]);

  for (const text of [jsonSchema, { format: { type: "json_object" } }]) {
    const none = ask(text, "none");
    assert.equal(none.format, undefined);
    assert.match(String(none.prompt[1]!.content), /JSON/);
    assert.deepEqual(none.downgraded, ["text.format"]);
  }
});

test("a schema gets a system message when the request has none", () => {
  const { options } = convert(
    { input: "hi", text: jsonSchema },
    { structuredOutput: "json-object" },
  );
  assert.equal(options.prompt[0]!.role, "system");
  assert.deepEqual(options.prompt[1], user("hi"));
});

test("the vendor's cache markers go on the finished options", () => {
  const { options } = convert(
    { input: "hi", max_output_tokens: 9 },
    {
      cache: (options) => {
        assert.equal(options.maxOutputTokens, 9);
        return { ...options, providerOptions: { anthropic: { cached: true } } };
      },
    },
  );
  assert.deepEqual(options.providerOptions, { anthropic: { cached: true } });
});

test("what only a stored Responses API can do is refused", () => {
  const input = "SECRET";
  refuses("append_only_tools", () => convert({ input, additional_tools: [] }));
  refuses("append_only_tools", () =>
    convert({ input: [{ type: "additional_tools", tools: [tool] }] }),
  );
  for (const body of [
    { input, previous_response_id: "SECRET" },
    { input, background: true },
    { input, conversation: "SECRET" },
    { input: [{ type: "item_reference", id: "SECRET" }] },
    { input, tools: [{ type: "file_search", name: "SECRET" }] },
    { input, tools: [tool], tool_choice: { type: "allowed_tools" } },
    { input, text: { format: { type: "SECRET" } } },
  ])
    refuses("unsupported_provider_capability", () => convert(body));
  refuses("web_search", () => convert({ input, tools: [{ type: "web_search" }] }));
  convert({
    input,
    previous_response_id: null,
    background: false,
    conversation: null,
  });
});

test("a malformed request is refused without quoting it", () => {
  refuses("invalid_request", () => convert("SECRET" as never));
  for (const body of [
    {},
    { input: 5 },
    { input: [5] },
    { input: [{ role: "SECRET", content: "SECRET" }] },
    { input: "SECRET", tools: ["SECRET"] },
    { input: "SECRET", tools: "SECRET" },
    { input: "SECRET", text: { format: "SECRET" } },
    {
      input: "SECRET",
      text: { format: { type: "json_schema", name: "SECRET" } },
    },
  ])
    refuses("invalid_request", () => convert(body));
});

// What Athena really sends

test("converts a request with a replayed turn", () => {
  const body = readRequest("replayed-turn");
  const { options, stream, downgraded } = convert(body, { strictTools: false });
  assert.equal(stream, true);
  assert.equal(options.reasoning, "medium");
  assert.deepEqual(downgraded.toSorted(), ["parallel_tool_calls", "tools.strict"]);
  assert.deepEqual(options.prompt, [
    { role: "system", content: "You read pages" },
    user("read it"),
    {
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "T",
          providerOptions: { anthropic: { signature: "s" } },
        },
        { type: "text", text: "Reading." },
        callPart("c1", { url: "a" }),
        callPart("c2"),
      ],
    },
    results("c1", "c2"),
    {
      role: "user",
      content: [
        { type: "text", text: "The image returned by tool call c1:" },
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: PNG },
        },
      ],
    },
    user("Finish now"),
  ]);
});

test("converts a conversation with a picture, a file and tool results", () => {
  const { prompt } = convert(readRequest("mixed-conversation")).options;
  assert.deepEqual(
    prompt.map(({ role }) => role),
    [
      "system",
      "user",
      "assistant",
      "user",
      "user",
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "user",
    ],
  );
  assert.deepEqual(prompt[2]!.content, [{ type: "text", text: "Good morning" }]);
  assert.deepEqual(prompt[6]!.content, [callPart("c1", { url: "a" })]);
  assert.deepEqual(prompt[7], results("c1"));
  assert.deepEqual(prompt[12], user("Answer briefly"));
});

// What the vendors' SDKs make of it

type FakeFetch = NonNullable<Exclude<Parameters<typeof createAnthropic>[0], undefined>["fetch"]>;

/** The body the vendor would receive. */
async function wire(
  make: (fetch: FakeFetch) => LanguageModelV4,
  options: LanguageModelV4CallOptions,
): Promise<any> {
  let body: unknown;
  const model = make(async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response("", { status: 418 });
  });
  await assert.rejects(async () => model.doStream(options), {
    statusCode: 418,
  });
  return body;
}

test("Chat vendors receive a history whole, without its reasoning", async () => {
  // It has no reasoning, and what the assistant said is split.
  const { options } = convert(readRequest("split-answers"), {
    missingReasoning: " ",
    separateTexts: true,
  });
  const settings = { apiKey: "fake", baseURL: "https://vendor.test/v1" };
  for (const make of [
    (fetch: FakeFetch) => createOpenAICompatible({ ...settings, name: "vendor", fetch })("model"),
    (fetch: FakeFetch) => createMoonshotAI({ ...settings, fetch })("kimi-k2.6"),
  ]) {
    const { messages } = await wire(make, options);
    assert.deepEqual(messages, [
      { role: "system", content: "S" },
      { role: "user", content: "look" },
      {
        role: "assistant",
        content: "Hello.\n\nAnother note.\n\nReading.",
        reasoning_content: " ",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "read", arguments: '{"url":"a"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "result c1" },
      { role: "assistant", content: "Done." },
      { role: "user", content: "thanks" },
    ]);
  }
});

test("DeepSeek receives a user message's texts apart and only images it takes", async () => {
  const { options } = convert(
    {
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "one" },
            { type: "input_text", text: "two" },
          ],
        },
        {
          role: "user",
          content: [
            { type: "input_image", image_url: `data:image/jpg;base64,${PNG}` },
            { type: "input_image", image_url: `data:image/bmp;base64,${PNG}` },
            { type: "input_image", image_url: "https://example.com/a" },
          ],
        },
        answer("ok"),
        go,
      ],
    },
    {
      separateTexts: true,
      imageTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
    },
    { supportedUrls: { "image/*": [/^https:/] } },
  );
  const { messages } = await wire(
    (fetch) => createDeepSeek({ apiKey: "fake", fetch })("deepseek-v4-pro"),
    options,
  );
  const note = "[An image was not sent to the model.]";
  assert.deepEqual(messages, [
    { role: "user", content: "one\n\ntwo" },
    {
      role: "user",
      content: [
        {
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${PNG}` },
        },
        { type: "text", text: note },
        { type: "text", text: `\n\n${note}` },
      ],
    },
    { role: "assistant", content: "ok", reasoning_content: "" },
    { role: "user", content: "go" },
  ]);
});

test("Claude receives an invented tool name in a form it accepts", async () => {
  const { options } = convert(
    {
      tools: [tool],
      input: [go, call("c1", "{}", "functions.read"), output("c1")],
    },
    { strictTools: false, toolNames: /^[a-zA-Z0-9_-]{1,128}$/ },
  );
  const { messages, tools } = await wire(
    (fetch) => createAnthropic({ apiKey: "fake", fetch })("claude-opus-5-6"),
    options,
  );
  assert.match(messages[1].content[0].name, /^functions_read_[a-z0-9]+$/);
  assert.equal(tools[0].name, "read");
});

/** Two turns, the first with parallel calls, as the plugins convert them. */
const convertConversation = (state: { first: object[]; parallel: object[]; final: object[] }) =>
  convert(
    {
      tools: [tool],
      input: [
        { role: "system", content: "S" },
        go,
        ...state.first,
        ...state.parallel,
        output("c1"),
        output("c2"),
        ...state.final,
        { role: "developer", content: "Finish now" },
      ],
    },
    { strictTools: false },
  );

test("Anthropic receives every thinking block signed and in its place", async () => {
  const signed = (signature: string) => ({ anthropic: { signature } });
  const { options } = convertConversation({
    first: [
      reasoning({ reasoning: [{ text: "T1", metadata: signed("s1") }] }),
      reasoning({
        reasoning: [{ text: "", metadata: { anthropic: { redactedData: "r1" } } }],
      }),
      answer("Reading."),
    ],
    parallel: [
      call("c1", '{"url":"a"}'),
      call("c2"),
      reasoning({
        toolCalls: { c1: { anthropic: { caller: { type: "direct" } } } },
      }),
    ],
    final: [
      reasoning({ reasoning: [{ text: "", metadata: signed("s2") }] }),
      answer("Done.", "msg_2"),
    ],
  });
  const body = await wire(
    (fetch) => createAnthropic({ apiKey: "fake", fetch })("claude-opus-5-6"),
    options,
  );
  assert.deepEqual(body.system, [{ type: "text", text: "S" }]);
  assert.deepEqual(body.messages, [
    { role: "user", content: [{ type: "text", text: "go" }] },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "T1", signature: "s1" },
        { type: "redacted_thinking", data: "r1" },
        { type: "text", text: "Reading." },
        {
          type: "tool_use",
          id: "c1",
          name: "read",
          input: { url: "a" },
          caller: { type: "direct" },
        },
        { type: "tool_use", id: "c2", name: "read", input: {} },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "c1", content: "result c1" },
        { type: "tool_result", tool_use_id: "c2", content: "result c2" },
      ],
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "", signature: "s2" },
        { type: "text", text: "Done." },
      ],
    },
    { role: "user", content: [{ type: "text", text: "Finish now" }] },
  ]);
});

test("Gemini receives its signatures on the call and on the piece of text", async () => {
  const signed = (thoughtSignature: string) => ({
    google: { thoughtSignature },
  });
  const { options } = convertConversation({
    first: [{ type: "reasoning", summary: [{ type: "summary_text", text: "T" }] }],
    parallel: [call("c1"), call("c2"), reasoning({ toolCalls: { c1: signed("s1") } })],
    final: [
      answer("Done. Bye.", "msg_2"),
      reasoning({
        texts: {
          msg_2: [
            { length: 5, metadata: signed("s2") },
            { length: 5 },
            { length: 0, metadata: signed("s3") },
          ],
        },
      }),
    ],
  });
  const body = await wire(
    (fetch) => createGoogle({ apiKey: "fake", fetch })("gemini-3.8-flash"),
    options,
  );
  const response = (id: string) => ({
    functionResponse: {
      id,
      name: "read",
      response: { name: "read", content: `result ${id}` },
    },
  });
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "S" }] });
  assert.deepEqual(body.contents, [
    { role: "user", parts: [{ text: "go" }] },
    {
      role: "model",
      parts: [
        { text: "T", thought: true },
        {
          functionCall: { id: "c1", name: "read", args: {} },
          thoughtSignature: "s1",
        },
        { functionCall: { id: "c2", name: "read", args: {} } },
      ],
    },
    { role: "user", parts: [response("c1"), response("c2")] },
    {
      role: "model",
      parts: [
        { text: "Done.", thoughtSignature: "s2" },
        { text: " Bye." },
        { text: "", thoughtSignature: "s3" },
      ],
    },
    { role: "user", parts: [{ text: "Finish now" }] },
  ]);
});

test("DeepSeek receives the reasoning of every turn", async () => {
  const { options } = convertConversation({
    first: [reasoning({ reasoning: [{ text: "T1" }] })],
    parallel: [call("c1", '{"url":"a"}'), call("c2")],
    final: [reasoning({ reasoning: [{ text: "T2" }] }), answer("Done.")],
  });
  const body = await wire(
    (fetch) => createDeepSeek({ apiKey: "fake", fetch })("deepseek-v4-pro"),
    options,
  );
  const made = (id: string, args: string) => ({
    id,
    type: "function",
    function: { name: "read", arguments: args },
  });
  assert.deepEqual(body.messages, [
    { role: "system", content: "S" },
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      reasoning_content: "T1",
      tool_calls: [made("c1", '{"url":"a"}'), made("c2", "{}")],
    },
    { role: "tool", tool_call_id: "c1", content: "result c1" },
    { role: "tool", tool_call_id: "c2", content: "result c2" },
    { role: "assistant", content: "Done.", reasoning_content: "T2" },
    { role: "user", content: "Finish now" },
  ]);
});

test("auto-only vendors get a tool instruction and only the named tool", () => {
  const tools = [tool, { ...tool, name: "write" }];
  for (const [choice, names, instruction] of [
    ["required", ["read", "write"], "You must call a tool now."],
    [{ type: "function", name: "read" }, ["read"], "You must call the read tool now."],
  ] as const) {
    const { options } = convert(
      {
        instructions: "First.",
        input: [{ role: "system", content: "Last." }, go],
        tools,
        tool_choice: choice,
      },
      { toolChoice: "auto" },
    );
    assert.deepEqual(options.toolChoice, { type: "auto" });
    assert.deepEqual(
      options.tools?.map((tool) => tool.type === "function" && tool.name),
      names,
    );
    assert.deepEqual(
      options.prompt.filter((message) => message.role === "system").at(-1)?.content,
      "Last.\n\n" + instruction,
    );
  }
});
