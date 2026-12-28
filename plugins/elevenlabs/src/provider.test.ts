import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type RecordedFile,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { harness, KEY, type VendorRequest } from "../../../test-support/harness";
import {
  allOf,
  soundOf,
  vendorSockets,
  type VendorSocket,
} from "../../../test-support/vendor-socket";
import { recordingForm } from "./hear";
import { createElevenLabsProvider } from "./provider";

const base = "https://api.elevenlabs.io";
const LIVE = "scribe_v3_live";
const FILES = "scribe_v3";
const signal = new AbortController().signal;

function setup(
  options: {
    answer?: (request: VendorRequest) => Response | Promise<Response>;
    met?: (socket: VendorSocket) => void;
  } = {},
) {
  const { sockets, webSocket } = vendorSockets(options.met);
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: base,
    answer: (request) => {
      assert.equal(request.headers.get("xi-api-key"), KEY);
      assert.ok(options.answer, request.url);
      return options.answer(request);
    },
    webSocket,
  });
  const { account } = h;
  return { ...h, account, sockets, provider: createElevenLabsProvider(h.api) };
}

/** A vendor that hears `text` in whatever it is sent. */
const hears = (text: string) => (socket: VendorSocket) => {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (JSON.parse(String(data)).commit)
      queueMicrotask(() => socket.says({ message_type: "committed_transcript", text }));
  };
  socket.open();
  socket.says({ message_type: "session_started", session_id: "s" });
};

const live = (call: Partial<{ languages: string[]; words: string[] }> = {}) => ({
  model: LIVE,
  audio: soundOf(new Uint8Array(32_000).fill(1)),
  languages: [],
  words: [],
  signal,
  ...call,
});

test("speech is put into words while it is said", async () => {
  const h = setup();
  const heard = h.provider.hearLive!({ ...live(), account: h.account });
  while (!h.sockets.length) await new Promise(setImmediate);
  const [socket] = h.sockets;
  assert.equal(socket!.headers.get("xi-api-key"), KEY);
  const url = new URL(socket!.url);
  assert.equal(url.origin + url.pathname, "wss://api.elevenlabs.io/v1/speech-to-text/realtime");
  assert.deepEqual(
    [...url.searchParams],
    [
      ["model_id", LIVE],
      ["audio_format", "pcm_16000"],
      ["commit_strategy", "manual"],
    ],
  );
  socket!.open();
  socket!.says({ message_type: "session_started", session_id: "s" });
  const words = allOf(await heard);
  await new Promise(setImmediate);
  const [sound, commit] = socket!.said;
  assert.deepEqual(sound, {
    message_type: "input_audio_chunk",
    audio_base_64: Buffer.alloc(32_000, 1).toString("base64"),
    commit: false,
    sample_rate: 16_000,
  });
  assert.deepEqual(commit, { ...sound, audio_base_64: "", commit: true });
  socket!.says({ message_type: "partial_transcript", text: "Good" });
  socket!.says({ message_type: "partial_transcript", text: "Good mor" });
  socket!.says({ message_type: "committed_transcript", text: "Good morning." });
  assert.deepEqual(await words, [
    { type: "partial", text: "Good" },
    { type: "partial", text: "Good mor" },
    { type: "final", text: "Good morning." },
  ]);
});

test("a word too short to be taken is made longer with silence", async () => {
  const h = setup({ met: hears("Yes.") });
  const audio = soundOf(new Uint8Array(3200).fill(1));
  await allOf(await h.provider.hearLive!({ ...live(), audio, account: h.account }));
  const silence = Buffer.from(h.sockets[0]!.said.at(-1).audio_base_64, "base64");
  assert.equal(silence.length, 16_000 - 3200);
  assert.ok(silence.every((byte) => byte === 0));
});

test("one language is named; with more of them a sentence may change between them", async () => {
  const asked = async (languages: string[], model = LIVE) => {
    const h = setup({ met: hears("") });
    await allOf(
      await h.provider.hearLive!({
        ...live({ languages }),
        model,
        account: h.account,
      }),
    );
    const { searchParams } = new URL(h.sockets[0]!.url);
    return [...searchParams].filter(([name]) => name.includes("lang"));
  };
  assert.deepEqual(await asked(["zh-Hans-CN"]), [["language_code", "zh"]]);
  assert.deepEqual(await asked(["en-US", "en-GB"]), [["language_code", "en"]]);
  assert.deepEqual(await asked(["zh-CN", "en-US"]), [["multilang_mode", "true"]]);
  // The older model has no such mode, and refuses the word.
  assert.deepEqual(await asked(["zh-CN", "en-US"], "scribe_v2_realtime"), [
    ["language_code", "zh"],
    ["secondary_languages", "en"],
  ]);
});

test("words are sent as far as the vendor takes them", async () => {
  const h = setup({ met: hears("") });
  const words = [
    "Phi",
    "a<b",
    "x".repeat(51),
    "one two three four five six",
    ...Array.from({ length: 150 }, (_, i) => `term number ${i}`),
  ];
  await allOf(await h.provider.hearLive!({ ...live({ words }), account: h.account }));
  const sent = new URL(h.sockets[0]!.url).searchParams.getAll("keyterms");
  assert.deepEqual(sent.slice(0, 2), ["Phi", "term number 0"]);
  assert.ok(sent.length <= 100);
  assert.ok(sent.join("").length <= 1000);
  assert.ok(sent.join("").length > 900);
});

test("what goes wrong while hearing is told in Athena's words, without what was said", async () => {
  for (const [type, code] of [
    ["auth_error", "key_rejected"],
    ["quota_exceeded", "quota"],
    ["rate_limited", "quota"],
    ["unaccepted_terms", "refused"],
    ["invalid_request", "refused"],
    ["resource_exhausted", "unreachable"],
    ["transcriber_error", "unreachable"],
  ]) {
    const h = setup({
      met: (socket) => {
        socket.open();
        socket.says({ message_type: type, error: "about: good morning" });
      },
    });
    await assert.rejects(h.provider.hearLive!({ ...live(), account: h.account }), {
      name: "SpeechError",
      code,
      detail: type,
    });
  }
});

const recording = (bytes = "sound"): RecordedFile => ({
  mimeType: "audio/mp4",
  bytes: bytes.length,
  read: () => soundOf(new TextEncoder().encode(bytes)),
});
const formOf = (request: VendorRequest) =>
  new Response(request.bytes as BodyInit, {
    headers: request.headers,
  }).formData();

test("a recording is put into words", async () => {
  let form!: FormData;
  const h = setup({
    answer: async (request) => {
      assert.equal(request.url, `${base}/v1/speech-to-text`);
      form = await formOf(request);
      return Response.json({
        text: " Hi there. ",
        language_code: "eng",
        words: [],
      });
    },
  });
  const heard = await h.provider.hearFile!({
    model: FILES,
    file: recording(),
    languages: ["zh-CN", "en-US"],
    words: ["Phi", "Athena"],
    speakers: false,
    signal,
    account: h.account,
  });
  assert.deepEqual(heard, { text: "Hi there.", language: "en" });
  const file = form.get("file") as File;
  assert.equal(await file.text(), "sound");
  assert.equal(file.type, "audio/mp4");
  form.delete("file");
  const languagesFor = async (model: string, languages: string[]) => {
    const sent = await recordingForm({
      model,
      file: recording(),
      languages,
      words: [],
      speakers: false,
      signal,
    } as never);
    return [...sent].filter(([name]) => name.includes("language"));
  };
  // Only the newest takes a second one, and another refuses the recording.
  assert.deepEqual(await languagesFor("scribe_v2", ["zh-CN", "en-US"]), []);
  assert.deepEqual(await languagesFor("scribe_v2", ["zh-CN"]), [["language_code", "zh"]]);
  assert.deepEqual(
    [...form],
    [
      ["model_id", FILES],
      ["tag_audio_events", "false"],
      ["diarize", "false"],
      ["language_code", "zh"],
      ["secondary_language_codes", "en"],
      ["keyterms", "Phi"],
      ["keyterms", "Athena"],
    ],
  );
});

test("who said what, and when, is told by sentence", async () => {
  const word = (text: string, start: number, speaker: string) => ({
    text,
    type: text === " " ? "spacing" : "word",
    start,
    end: start + 0.5,
    speaker_id: speaker,
  });
  const h = setup({
    answer: async (request) => {
      assert.equal((await formOf(request)).get("diarize"), "true");
      return Response.json({
        text: "Hello there. Well. Yes?",
        language_code: "en",
        words: [
          word("Hello", 0, "speaker_0"),
          word(" ", 0.5, "speaker_0"),
          word("there.", 1, "speaker_0"),
          word(" ", 1.5, "speaker_0"),
          word("Well.", 2, "speaker_0"),
          word(" ", 2.5, "speaker_0"),
          word("Yes?", 3, "speaker_1"),
        ],
      });
    },
  });
  const { segments } = await h.provider.hearFile!({
    model: FILES,
    file: recording(),
    languages: [],
    words: [],
    speakers: true,
    signal,
    account: h.account,
  });
  assert.deepEqual(segments, [
    { start: 0, end: 1.5, text: "Hello there.", speaker: "speaker_0" },
    { start: 2, end: 2.5, text: "Well.", speaker: "speaker_0" },
    { start: 3, end: 3.5, text: "Yes?", speaker: "speaker_1" },
  ]);
});

const say = {
  text: "See [1], please.",
  voice: "voice/1",
  languages: [],
  signal,
};

test("a sentence is spoken word for word in the voice asked for", async () => {
  const bodies: unknown[] = [];
  const h = setup({
    answer: (request) => {
      assert.equal(
        request.url,
        `${base}/v1/text-to-speech/voice%2F1/stream?output_format=pcm_24000`,
      );
      bodies.push(request.json());
      return new Response(new Uint8Array([1, 2, 3, 4]));
    },
  });
  const speak = async (call: object) =>
    allOf(
      await h.provider.speak!({
        ...say,
        model: "eleven_flash_v2_5",
        account: h.account,
        ...call,
      }),
    );
  assert.deepEqual(await speak({}), [new Uint8Array([1, 2, 3, 4])]);
  await speak({ speed: 1.1, direction: "warmly" });
  await speak({ model: "eleven_v4", direction: "warm, [slowly]" });
  assert.deepEqual(bodies, [
    { text: say.text, model_id: "eleven_flash_v2_5" },
    // This model would read a direction aloud.
    {
      text: say.text,
      model_id: "eleven_flash_v2_5",
      voice_settings: { speed: 1.1 },
    },
    // To this one, what is in brackets is not text.
    { text: "[warm, slowly] See (1), please.", model_id: "eleven_v4" },
  ]);
});

test("a direction becomes a tag of a few words, its first ones", async () => {
  const texts: string[] = [];
  const h = setup({
    answer: (request) => {
      texts.push((request.json() as { text: string }).text);
      return new Response(new Uint8Array([1, 2]));
    },
  });
  for (const direction of [
    // As a podcast gives it: the line's, the host's and the show's.
    "兴奋，像迫不及待要分享一个大好消息. 年轻清亮的女声，情绪转换自然。. 严格逐字朗读，没有旁白与额外台词。",
    "得意地笑，尾音上扬",
    "Low, steady voice, restrained urgency. Two friends, relaxed",
    "trying to sound calm while secretly panicking about it",
    "像迫不及待要跟所有人分享一个天大的好消息",
    " . ",
  ])
    await allOf(
      await h.provider.speak!({
        ...say,
        text: "Hi.",
        model: "eleven_v4",
        account: h.account,
        direction,
      }),
    );
  assert.deepEqual(texts, [
    "[兴奋] Hi.",
    "[得意地笑，尾音上扬] Hi.",
    "[Low, steady voice, restrained urgency] Hi.",
    "[trying to sound calm while secretly] Hi.",
    "Hi.",
    "Hi.",
  ]);
});

test("a voice that is gone is an error, not another voice", async () => {
  const refused = (status: number, detail: object) =>
    setup({ answer: () => Response.json({ detail }, { status }) });
  for (const [status, detail, code] of [
    [404, { code: "voice_not_found", type: "not_found" }, "unsupported"],
    [400, { code: "text_too_long" }, "unsupported"],
    [401, { code: "unauthorized", status: "quota_exceeded" }, "quota"],
    [401, { code: "unauthorized", status: "invalid_api_key" }, "key_rejected"],
    [403, { code: "insufficient_permissions" }, "key_rejected"],
    [403, { code: "voice_access_denied" }, "unsupported"],
    [403, { code: "model_access_denied" }, "unsupported"],
    [403, { code: "subscription_required" }, "refused"],
    [403, { code: "feature_not_available" }, "refused"],
  ] as const) {
    const h = refused(status, detail);
    await assert.rejects(h.provider.speak!({ ...say, model: "eleven_v4", account: h.account }), {
      name: "SpeechError",
      code,
    });
  }
});

test("a free account's two sentences at once are not made three", async () => {
  let refuse = true;
  const h = setup({
    answer: () => {
      if (h.requests.length === 1 && refuse) {
        refuse = false;
        return Response.json({ detail: { code: "concurrent_limit_exceeded" } }, { status: 429 });
      }
      return new Response(new Uint8Array([1, 2]), {
        headers: { "maximum-concurrent-requests": "3" },
      });
    },
  });
  const speak = () => h.provider.speak!({ ...say, model: "eleven_v4", account: h.account });
  const [first, second, third, fourth] = [speak(), speak(), speak(), speak()];
  while (h.requests.length < 3) await new Promise(setImmediate);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The first waits to ask again; the vendor has said it takes three.
  assert.equal(h.requests.length, 3);
  assert.deepEqual(await allOf(await second), [new Uint8Array([1, 2])]);
  for (const one of [third, fourth, first])
    assert.deepEqual(await allOf(await one), [new Uint8Array([1, 2])]);
  assert.equal(h.requests.length, 5);
});

test("every page of the person's voices is read", async () => {
  const h = setup({
    answer: ({ url }) =>
      url.includes("next_page_token=more")
        ? Response.json({ voices: [{ voice_id: "b" }], has_more: false })
        : Response.json({
            voices: [
              {
                voice_id: "a",
                name: "Aria",
                labels: { gender: "female", accent: "american" },
                preview_url: "https://storage.example.com/a.mp3",
                verified_languages: [
                  { language: "en", locale: "en-US" },
                  { language: "zh", locale: "cmn-CN" },
                  { language: "en", locale: "en-GB" },
                ],
              },
              {
                voice_id: "c",
                name: "C",
                labels: { gender: "neutral" },
                preview_url: "http://x",
              },
              { name: "no id" },
            ],
            has_more: true,
            next_page_token: "more",
          }),
  });
  const voices = await h.provider.voices!({
    model: "eleven_v4",
    signal,
    account: h.account,
  });
  assert.deepEqual(voices, [
    {
      id: "a",
      name: "Aria",
      gender: "female",
      accent: "en-US",
      languages: ["en", "zh"],
      sample: "https://storage.example.com/a.mp3",
    },
    { id: "c", name: "C" },
    { id: "b", name: "b" },
  ]);
  assert.equal(h.requests[0]!.url, `${base}/v2/voices?page_size=100`);
});

test("models are listed with what each can do", async () => {
  const h = setup({
    answer: () =>
      Response.json([
        {
          model_id: "eleven_v4",
          name: "Eleven v4",
          can_do_text_to_speech: true,
          languages: [{ language_id: "en" }, { language_id: "zh" }],
        },
        { model_id: "eleven_other", can_do_text_to_speech: true },
        { model_id: "eleven_sts", can_do_text_to_speech: false },
      ]),
  });
  const models = await h.provider.listModels!(h.account);
  const speech = (id: string) => models.find((model) => model.id === id)?.capabilities.speech;
  assert.deepEqual(speech("eleven_v4"), {
    speak: { streams: true, direction: true, languages: ["en", "zh"] },
  });
  // Nothing is known of how fast a model speaks that is not written down.
  assert.deepEqual(speech("eleven_other"), { speak: { streams: true } });
  assert.equal(speech("eleven_sts"), undefined);
  assert.equal(speech(LIVE)?.hearLive?.partials, true);
  assert.equal(speech(LIVE)?.hearLive?.mixedLanguages, true);
  assert.equal(speech(FILES)?.hearFile?.speakersUpToSeconds, 15 * 60 * 60);
  for (const { id, kinds } of models) assert.equal(kinds?.length, 1, `${id} does one thing`);
});

test("without the list of voices' models, hearing can still be chosen", async () => {
  const h = setup({ answer: () => new Response("", { status: 500 }) });
  await assert.rejects(
    h.provider.listModels!(h.account),
    (error: unknown) =>
      error instanceof PartialModelCatalogError && error.models.some(({ id }) => id === LIVE),
  );
});

test("a key is checked, and one with few permissions is still a key", async () => {
  const checked = (status: number, detail: object = {}) => {
    const h = setup({ answer: () => Response.json({ detail }, { status }) });
    return h.provider.validateSettings!(
      { settings: {}, fetch: h.api.fetch, secret: async () => undefined },
      h.account,
    );
  };
  await checked(200);
  await checked(401, { status: "missing_permissions" });
  await assert.rejects(
    checked(401, { status: "invalid_api_key", message: "Invalid API key" }),
    (error: unknown) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === "Invalid API key",
  );
});
