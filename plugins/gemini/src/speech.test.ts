import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  PartialModelCatalogError,
  type HearFileCall,
  type HearLiveCall,
  type SpeakCall,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { harness, KEY, sse, streamed, type VendorRequest } from "../../../test-support/harness";
import {
  allOf,
  soundOf,
  vendorSockets,
  type VendorSocket,
} from "../../../test-support/vendor-socket";
import { createGeminiProvider } from "./provider";

const origin = "https://generativelanguage.googleapis.com";
const base = `${origin}/v1beta`;
const LIVE = "gemini-transcribe-live-1";
const FILES = "gemini-transcribe-1";
const SPEAKS = "gemini-3.8-flash-tts";
const signal = new AbortController().signal;
const wrongKey = readFileSync(new URL("../__fixtures__/bad-key.body", import.meta.url), "utf8");

function setup(
  options: {
    answer?: (request: VendorRequest) => Response | Promise<Response>;
    met?: (socket: VendorSocket) => void;
  } = {},
) {
  const { sockets, webSocket } = vendorSockets(options.met);
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: origin,
    answer: (request) => {
      assert.ok(options.answer, request.url);
      return options.answer(request);
    },
    webSocket,
  });
  const provider = createGeminiProvider(h.api);
  const { account } = h;
  return {
    ...h,
    sockets,
    provider,
    hear: (call: Partial<HearLiveCall> = {}) =>
      provider.hearLive!({
        model: LIVE,
        audio: soundOf(new Uint8Array(3200).fill(1)),
        languages: [],
        words: [],
        signal,
        account,
        ...call,
      }),
    hearFile: (call: Partial<HearFileCall> = {}) =>
      provider.hearFile!({
        model: FILES,
        file: recording(),
        languages: [],
        words: [],
        speakers: false,
        signal,
        account,
        ...call,
      }),
    speak: (call: Partial<SpeakCall> = {}) =>
      provider.speak!({
        model: SPEAKS,
        text: "Good morning.",
        voice: "Kore",
        languages: [],
        signal,
        account,
        ...call,
      }),
    voices: () => provider.voices!({ model: SPEAKS, signal, account }),
  };
}

const settled = () => new Promise(setImmediate);
const says = (socket: VendorSocket, serverContent: object) => socket.says({ serverContent }, true);
const met = (socket: VendorSocket) => {
  socket.open();
  socket.says({ setupComplete: {} }, true);
};
/** A vendor that hears `text` in whatever it is sent. */
const hears = (text: string) => (socket: VendorSocket) => {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (JSON.parse(String(data)).realtimeInput?.activityEnd)
      queueMicrotask(() => {
        says(socket, { inputTranscription: { text } });
        says(socket, { turnComplete: true });
      });
  };
  met(socket);
};

test("speech is put into words while it is said", async () => {
  const h = setup();
  const heard = h.hear();
  while (!h.sockets.length) await settled();
  const socket = h.sockets[0]!;
  const url = new URL(socket.url);
  assert.equal(
    url.origin + url.pathname,
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  );
  assert.deepEqual([...url.searchParams], [["key", KEY]]);
  socket.open();
  await settled();
  assert.deepEqual(
    socket.said,
    [
      {
        setup: {
          model: `models/${LIVE}`,
          generationConfig: { responseModalities: ["TEXT"] },
          realtimeInputConfig: {
            automaticActivityDetection: { disabled: true },
          },
          inputAudioTranscription: { languageCodes: [], customVocabulary: [] },
        },
      },
    ],
    "no sound goes before the vendor is ready",
  );
  socket.says({ setupComplete: {} }, true);
  const words = allOf(await heard);
  await settled();
  assert.deepEqual(socket.said.slice(1), [
    { realtimeInput: { activityStart: {} } },
    {
      realtimeInput: {
        audio: {
          data: Buffer.alloc(3200, 1).toString("base64"),
          mimeType: "audio/pcm;rate=16000",
        },
      },
    },
    { realtimeInput: { activityEnd: {} } },
  ]);
  says(socket, { interimInputTranscription: { text: "Good" } });
  says(socket, { interimInputTranscription: { text: "Good mourning" } });
  // It settles a piece by itself, and goes on.
  says(socket, { inputTranscription: { text: "Good morning." } });
  says(socket, { interimInputTranscription: { text: " How" } });
  says(socket, { inputTranscription: { text: " How are you?" } });
  says(socket, { turnComplete: true });
  assert.deepEqual(await words, [
    { type: "partial", text: "Good" },
    { type: "partial", text: "Good mourning" },
    { type: "partial", text: "Good morning." },
    { type: "partial", text: "Good morning. How" },
    { type: "partial", text: "Good morning. How are you?" },
    { type: "final", text: "Good morning. How are you?" },
  ]);
});

test("languages and words are sent the way the vendor takes them", async () => {
  const asked = async (call: Partial<HearLiveCall>) => {
    const h = setup({ met: hears("") });
    await allOf(await h.hear(call));
    return h.sockets[0]!.said[0].setup.inputAudioTranscription;
  };
  assert.deepEqual(await asked({ languages: ["zh-CN", "en-GB", "en-AU", "yue", "es-MX"] }), {
    languageCodes: ["cmn-Hans-CN", "en-GB", "en-US", "yue-Hant-HK", "es-419"],
    customVocabulary: [],
  });
  // It names no code for these, and finds a language without one.
  assert.deepEqual(await asked({ languages: ["zh-TW", "cy"] }), {
    languageCodes: [],
    customVocabulary: [],
  });
  // The likeliest has no code: the others alone would lean away from it.
  assert.deepEqual(await asked({ languages: ["zh-TW", "en"] }), {
    languageCodes: [],
    customVocabulary: [],
  });
  const words = ["Phi", " ", ...Array.from({ length: 1200 }, (_, i) => `w${i}`)];
  const { customVocabulary } = await asked({ words });
  assert.equal(customVocabulary.length, 1000);
  assert.deepEqual(customVocabulary.slice(0, 2), ["Phi", "w0"]);
});

test("a wrong key is told from another refusal of the socket", async () => {
  for (const end of [
    (socket: VendorSocket) => socket.refused(400),
    (socket: VendorSocket) => (socket.open(), socket.closed(1008)),
  ]) {
    const wrong = setup({
      met: end,
      answer: ({ url }) => {
        assert.equal(url, `${base}/models?pageSize=1`);
        return new Response(wrongKey, { status: 400 });
      },
    });
    await assert.rejects(wrong.hear(), { code: "key_rejected" });
    const right = setup({
      met: end,
      answer: () => Response.json({ models: [] }),
    });
    await assert.rejects(right.hear(), { code: "refused" });
  }
  const busy = setup({
    met: (socket) => (socket.open(), socket.closed(1011)),
  });
  await assert.rejects(busy.hear(), { code: "unreachable" });
});

test("a stop ends the hearing", async () => {
  const stop = new AbortController();
  const h = setup({ met });
  const heard = await h.hear({ signal: stop.signal });
  stop.abort(new Error("stopped"));
  await assert.rejects(allOf(heard), /stopped/);
  assert.equal(h.sockets[0]!.readyState, 3);
});

const recording = (mimeType = "audio/mp4") => ({
  mimeType,
  bytes: 5,
  read: () => soundOf(new TextEncoder().encode("sound")),
});
const wordInfo = (text: string, start: number, speaker?: string) => ({
  type: "word_info",
  text,
  language_code: "en-US",
  start_offset: `${start}s`,
  end_offset: `${start + 0.5}s`,
  ...(speaker && { speaker }),
});
const written = (text: string, annotations: object[] = []) => ({
  status: "completed",
  steps: [
    { type: "thought" },
    { type: "model_output", content: [{ type: "text", text, annotations }] },
  ],
});

test("a recording is put into words, and not kept by the vendor", async () => {
  const h = setup({
    answer: (request) => {
      assert.equal(request.url, `${base}/interactions`);
      assert.equal(request.headers.get("x-goog-api-key"), KEY);
      assert.deepEqual(request.json(), {
        model: FILES,
        store: false,
        input: [
          {
            type: "audio",
            data: Buffer.from("sound").toString("base64"),
            mime_type: "audio/m4a",
          },
        ],
        generation_config: {
          transcription_config: {
            language_codes: ["cmn-Hans-CN", "en-US"],
            custom_vocabulary: ["Phi", "Athena"],
            mode: { type: "verbatim" },
          },
        },
      });
      return Response.json(
        written("Hi there. ", [{ type: "word_info", text: "Hi there.", language_code: "en-US" }]),
      );
    },
  });
  assert.deepEqual(
    await h.hearFile({
      languages: ["zh-CN", "en-US"],
      words: ["Phi", "Athena"],
    }),
    { text: "Hi there.", language: "en" },
  );
});

test("who said what, and when, is told by sentence", async () => {
  const h = setup({
    answer: (request) => {
      assert.deepEqual(request.json().generation_config.transcription_config.mode, {
        type: "verbatim",
        diarization_mode: "speaker",
        timestamp_granularities: ["word"],
      });
      return Response.json(
        written("Hello thére. Well, well. Yes? 好的。行。", [
          wordInfo("Hello", 0, "spk:0"),
          wordInfo("thére", 1, "spk:0"),
          wordInfo("Well,", 2, "spk:0"),
          wordInfo("well.", 3, "spk:0"),
          wordInfo("Yes?", 4, "spk:1"),
          wordInfo("好的", 5, "spk:0"),
          wordInfo("行", 6, "spk:0"),
        ]),
      );
    },
  });
  const { segments } = await h.hearFile({ speakers: true });
  assert.deepEqual(segments, [
    { start: 0, end: 1.5, text: "Hello thére.", speaker: "spk:0" },
    { start: 2, end: 3.5, text: "Well, well.", speaker: "spk:0" },
    { start: 4, end: 4.5, text: "Yes?", speaker: "spk:1" },
    { start: 5, end: 5.5, text: "好的。", speaker: "spk:0" },
    { start: 6, end: 6.5, text: "行。", speaker: "spk:0" },
  ]);
});

test("only sound the vendor names is sent, under the name it knows", async () => {
  const types: string[] = [];
  const h = setup({
    answer: (request) => {
      types.push(request.json().input[0].mime_type);
      return Response.json(written(""));
    },
  });
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/x-m4a",
    "application/ogg",
    "audio/x-wav",
    "audio/mpeg",
  ])
    assert.deepEqual(await h.hearFile({ file: recording(type) }), { text: "" });
  assert.deepEqual(types, ["audio/webm", "audio/m4a", "audio/ogg", "audio/wav", "audio/mpeg"]);
  await assert.rejects(h.hearFile({ file: recording("audio/amr") }), {
    code: "unsupported",
    detail: "audio/amr",
  });
  assert.equal(types.length, 5);
});

test("half a transcript is an error, not a transcript", async () => {
  const h = setup({
    answer: () => Response.json({ ...written("Good"), status: "incomplete" }),
  });
  await assert.rejects(h.hearFile(), { code: "refused", detail: "incomplete" });
});

const delta = (...bytes: number[]) => ({
  event_type: "step.delta",
  index: 0,
  delta: { type: "audio", data: Buffer.from(bytes).toString("base64") },
});
const completed = {
  event_type: "interaction.completed",
  interaction: { status: "completed" },
};

test("a sentence is spoken word for word, and heard as it is made", async () => {
  let vendor!: ReadableStreamDefaultController<Uint8Array>;
  const say = (...events: object[]) => vendor.enqueue(new TextEncoder().encode(sse(...events)));
  const h = setup({
    answer: (request) => {
      assert.equal(request.url, `${base}/interactions`);
      assert.deepEqual(request.json(), {
        model: SPEAKS,
        store: false,
        stream: true,
        input: [
          {
            type: "user_input",
            content: [{ type: "text", text: "Good morning." }],
          },
        ],
        response_format: {
          type: "audio",
          mime_type: "audio/l16",
          sample_rate: 24_000,
        },
        generation_config: { speech_config: [{ voice: "Kore" }] },
      });
      return streamed(
        new ReadableStream({
          start: (controller) => void (vendor = controller),
        }),
      );
    },
  });
  const reader = (await h.speak()).getReader();
  say({ event_type: "interaction.created", interaction: {} }, delta(1, 2));
  assert.deepEqual((await reader.read()).value, new Uint8Array([1, 2]));
  say(delta(3, 4), completed);
  vendor.close();
  assert.deepEqual((await reader.read()).value, new Uint8Array([3, 4]));
  assert.equal((await reader.read()).done, true);
});

test("a direction is not part of what is said, nor is the text a direction", async () => {
  const asked: any[] = [];
  const h = setup({
    answer: (request) => {
      asked.push(request.json().input[0].content[0]);
      return streamed(sse(delta(1, 2), completed));
    },
  });
  await allOf(await h.speak({ direction: "warm and slow" }));
  await allOf(await h.speak({ text: "Type <short pause>, <<b>> if 3 < 5." }));
  assert.deepEqual(asked, [
    {
      type: "text",
      text: "Good morning.",
      annotations: [{ type: "speech_metadata", style: "warm and slow" }],
    },
    { type: "text", text: "Type (short pause), (b) if 3 < 5." },
  ]);
});

test("speech that breaks off is an error", async () => {
  for (const [events, code, detail] of [
    [[delta(1, 2)], "unreachable", undefined],
    [
      [
        delta(1, 2),
        {
          event_type: "error",
          error: { code: "quota_exceeded", message: "about: good morning" },
        },
      ],
      "quota",
      "quota_exceeded",
    ],
    [
      [{ event_type: "error", error: { code: "gateway_timeout" } }],
      "unreachable",
      "gateway_timeout",
    ],
    [[{ event_type: "error", error: { code: "language" } }], "unsupported", "language"],
    [[{ event_type: "error", error: { code: "safety" } }], "refused", "safety"],
    [[{ ...completed, interaction: { status: "failed" } }], "refused", "failed"],
    [[completed], "refused", "no sound"],
  ] as const) {
    const h = setup({ answer: () => streamed(sse(...events)) });
    await assert.rejects(allOf(await h.speak()), (thrown: any) => {
      assert.equal(thrown.name, "SpeechError");
      assert.equal(thrown.code, code);
      if (detail) assert.equal(thrown.detail, detail);
      return true;
    });
  }
});

test("a refusal is told by its code alone, and an unknown voice as such", async () => {
  const refused = (status: number, code: string) => () =>
    Response.json({ error: { code, message: "about: good morning" } }, { status });
  for (const [status, vendorCode, code] of [
    [400, "invalid_request", "unsupported"],
    [404, "not_found", "unsupported"],
    [401, "authentication", "key_rejected"],
    [402, "payment_required", "quota"],
    [429, "rate_limit_exceeded", "quota"],
    [503, "service_unavailable", "unreachable"],
  ] as const)
    await assert.rejects(setup({ answer: refused(status, vendorCode) }).speak({ voice: "Gone" }), {
      name: "SpeechError",
      code,
      detail: `${status} ${vendorCode}`,
    });
  await assert.rejects(setup({ answer: refused(400, "invalid_request") }).hearFile(), {
    code: "refused",
  });
  const wrong = () => new Response(wrongKey, { status: 400 });
  for (const ask of ["speak", "hearFile", "voices"] as const)
    await assert.rejects(setup({ answer: wrong })[ask](), {
      code: "key_rejected",
    });
});

test("every page of the voices is read, the person's own included", async () => {
  const h = setup({
    answer: ({ url }) =>
      url.includes("page_token=more")
        ? Response.json({ voices: [{ id: "Puck" }] })
        : Response.json({
            voices: [
              {
                id: "voice_1",
                type: "prompted",
                display_name: "Ogre",
                gender: "neutral",
              },
              {
                id: "Kore",
                type: "prebuilt",
                display_name: "Kore",
                gender: "female",
                language_code: "en-US",
                accent: "American",
              },
              { id: "Li", gender: "male", language_code: "zh" },
              { display_name: "no id" },
            ],
            next_page_token: "more",
          }),
  });
  assert.deepEqual(await h.voices(), [
    { id: "voice_1", name: "Ogre" },
    {
      id: "Kore",
      name: "Kore",
      gender: "female",
      languages: ["en-US"],
      accent: "en-US",
    },
    { id: "Li", name: "Li", gender: "male", languages: ["zh"] },
    { id: "Puck", name: "Puck" },
  ]);
  assert.equal(h.requests[0]!.url, `${base}/voices?page_size=1000`);
});

test("speech models are listed with what each can do, once", async () => {
  const names = [LIVE, FILES, SPEAKS, "gemini-3.8-flash-lite-tts"];
  const listed = async (ids: string[], catalog: Response) => {
    const h = setup({
      answer: ({ url }) =>
        url.startsWith(`${base}/models`)
          ? Response.json({
              models: ids.map((id) => ({
                name: `models/${id}`,
                supportedGenerationMethods: ["generateContent"],
              })),
            })
          : catalog.clone(),
    });
    return h.provider.listModels!(h.account, { asked: true });
  };
  const models = await listed(
    ["gemini-a", ...names],
    Response.json({
      google: {
        models: {
          "gemini-a": {
            id: "gemini-a",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
          },
        },
      },
    }),
  );
  assert.deepEqual(
    models.map(({ id, kinds }) => [id, kinds]),
    [
      ["gemini-a", ["responses", "chat"]],
      [LIVE, ["hearLive"]],
      [FILES, ["hearFile"]],
      [SPEAKS, ["speak"]],
      ["gemini-3.8-flash-lite-tts", ["speak"]],
    ],
  );
  const [, live, files, full, lite] = models.map(({ capabilities }) => capabilities.speech);
  assert.deepEqual(live, {
    hearLive: { partials: true, mixedLanguages: true, words: 1000 },
  });
  assert.equal(files?.hearFile?.speakersUpToSeconds, 15 * 60);
  assert.equal(full?.speak?.streams, true);
  assert.equal(full?.speak?.direction, true);
  assert.ok(full?.speak?.languages?.includes("th"));
  assert.ok(!lite?.speak?.languages?.includes("th"));
  // A model the account does not have is not offered.
  await assert.rejects(
    listed(["gemini-a", FILES], new Response(null, { status: 503 })),
    (error: unknown) =>
      error instanceof PartialModelCatalogError &&
      error.models.map(({ id }) => id).join() === `gemini-a,${FILES}`,
  );
});
