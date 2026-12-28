import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PartialModelCatalogError,
  speechMatches,
  type RecordedFile,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { harness, KEY, type VendorRequest } from "../../../test-support/harness";
import {
  allOf,
  soundOf,
  vendorSockets,
  type VendorSocket,
} from "../../../test-support/vendor-socket";
import manifest from "../athena-plugin.json";
import { createXaiProvider } from "./provider";

const base = "https://api.grok.com/v1";
const HEARS = "grok-voice-transcribe-2.0";
const SPEAKS = "text-to-speech";
const signal = new AbortController().signal;
const wrongKey = () =>
  Response.json(
    { code: "invalid-argument", error: "Incorrect API key provided." },
    { status: 400 },
  );

function setup(
  options: {
    answer?: (request: VendorRequest) => Response | Promise<Response>;
    met?: (socket: VendorSocket) => void;
  } = {},
) {
  const { sockets, webSocket } = vendorSockets(options.met);
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: new URL(base).origin,
    answer: (request) => {
      assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
      assert.ok(options.answer, request.url);
      return options.answer(request);
    },
    webSocket,
  });
  return { ...h, sockets, provider: createXaiProvider(h.api) };
}

const ready = (socket: VendorSocket) => {
  socket.open();
  socket.says({ type: "transcript.created", id: "s" });
};

/** A vendor that sends `events` when all of the sound was sent. */
const answers =
  (...events: object[]) =>
  (socket: VendorSocket) => {
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      send(data);
      if (typeof data === "string")
        queueMicrotask(() => events.forEach((event) => socket.says(event)));
    };
    ready(socket);
  };
const done = (text = "") => ({ type: "transcript.done", text, duration: 1 });
const interim = (text: string, start: number) => ({
  type: "transcript.partial",
  text,
  start,
  is_final: false,
  speech_final: false,
});
const chunk = (text: string, start: number) => ({
  ...interim(text, start),
  is_final: true,
});
const sentence = (text: string, start: number) => ({
  ...chunk(text, start),
  speech_final: true,
});

const live = (call: Partial<{ languages: string[]; words: string[] }> = {}) => ({
  model: HEARS,
  audio: soundOf(new Uint8Array(32_000).fill(1)),
  languages: [],
  words: [],
  signal,
  ...call,
});

async function heard(...events: object[]) {
  const h = setup({ met: answers(...events) });
  const all = await allOf(await h.provider.hearLive!({ ...live(), account: h.account }));
  return all.map(({ type, text }) => `${type}: ${text}`);
}

async function asked(call: Parameters<typeof live>[0]) {
  const h = setup({ met: answers(done()) });
  await allOf(await h.provider.hearLive!({ ...live(call), account: h.account }));
  return new URL(h.sockets[0]!.url).searchParams;
}

test("what the plugin can do is what its manifest says", () => {
  const { provider } = setup();
  const [listed] = manifest.contributes.providers;
  assert.deepEqual(provider.supports, listed!.supports);
  assert.ok(speechMatches(provider));
});

test("speech is put into words while it is said", async () => {
  const h = setup();
  const words = h.provider.hearLive!({ ...live(), account: h.account });
  while (!h.sockets.length) await new Promise(setImmediate);
  const [socket] = h.sockets;
  assert.equal(socket!.headers.get("authorization"), `Bearer ${KEY}`);
  const url = new URL(socket!.url);
  assert.equal(url.origin + url.pathname, "wss://api.grok.com/v1/stt");
  assert.deepEqual(
    [...url.searchParams],
    [
      ["model", HEARS],
      ["encoding", "pcm"],
      ["sample_rate", "16000"],
      ["interim_results", "true"],
      ["endpointing", "5000"],
    ],
  );
  socket!.open();
  await new Promise(setImmediate);
  assert.deepEqual(socket!.sent, []);
  socket!.says({ type: "transcript.created", id: "s" });
  const all = allOf(await words);
  await new Promise(setImmediate);
  assert.deepEqual(socket!.sent, [
    new Uint8Array(32_000).fill(1),
    JSON.stringify({ type: "audio.done" }),
  ]);
  socket!.says(interim("Good", 0));
  socket!.says(interim("Good mor", 0));
  socket!.says(sentence("Good morning.", 0));
  socket!.says(done());
  assert.deepEqual(await all, [
    { type: "partial", text: "Good" },
    { type: "partial", text: "Good mor" },
    { type: "partial", text: "Good morning." },
    { type: "final", text: "Good morning." },
  ]);
});

test("pieces of a sentence, and sentences, are put together", async () => {
  assert.deepEqual(
    await heard(
      chunk("I will buy", 0),
      interim("two", 3),
      chunk("two of those,", 3),
      interim("please", 6),
      // It is said whole once more when it is over.
      sentence("I will buy two of those, please.", 0),
      interim("Thank", 12),
      chunk("Thank you.", 12),
      done(),
    ),
    [
      "partial: I will buy",
      "partial: I will buy two",
      "partial: I will buy two of those,",
      "partial: I will buy two of those, please",
      "partial: I will buy two of those, please.",
      "partial: I will buy two of those, please. Thank",
      "partial: I will buy two of those, please. Thank you.",
      "final: I will buy two of those, please. Thank you.",
    ],
  );
});

test("a text that starts over from an earlier moment replaces what it covers", async () => {
  assert.deepEqual(
    await heard(chunk("I will", 0), interim("I will buy", 0), chunk("buy two", 3), done()),
    ["partial: I will", "partial: I will buy", "partial: I will buy two", "final: I will buy two"],
  );
});

test("no spaces are put between words that are written without", async () => {
  assert.deepEqual(
    (await heard(chunk("今天天气", 0), chunk("很好。", 3), done())).at(-1),
    "final: 今天天气很好。",
  );
  assert.deepEqual(
    (await heard(chunk("오늘은", 0), chunk("좋아요.", 3), done())).at(-1),
    "final: 오늘은 좋아요.",
  );
  assert.deepEqual(
    (await heard(chunk("Say", 0), chunk("hello 你好", 3), done())).at(-1),
    "final: Say hello 你好",
  );
});

test("silence takes nothing back, and the vendor's own last word counts", async () => {
  assert.deepEqual((await heard(chunk("Yes.", 0), sentence("", 0), done())).at(-1), "final: Yes.");
  assert.deepEqual(await heard(interim("Yes", 0), done("Yes, sure.")), [
    "partial: Yes",
    "final: Yes, sure.",
  ]);
  assert.deepEqual(await heard(done()), ["final: "]);
});

test("the likeliest language the vendor knows is named, and numbers are written in it", async () => {
  const named = async (...languages: string[]) => {
    const params = await asked({ languages });
    return [params.get("language"), params.get("format")];
  };
  assert.deepEqual(await named(), [null, null]);
  assert.deepEqual(await named("zh-Hans-CN", "en-US"), ["zh", "true"]);
  assert.deepEqual(await named("pt-PT"), ["pt-PT", "true"]);
  assert.deepEqual(await named("pt-BR"), ["pt", "true"]);
  // It finds out by itself what it has no code for.
  assert.deepEqual(await named("he"), [null, null]);
});

test("words are sent as far as the vendor takes them", async () => {
  const words = ["Phi", "x".repeat(51), ...Array.from({ length: 150 }, (_, i) => `term & ${i}`)];
  const sent = (await asked({ words })).getAll("keyterm");
  assert.equal(sent.length, 100);
  assert.deepEqual(sent.slice(0, 2), ["Phi", "term & 0"]);
});

test("what goes wrong while hearing is told without the vendor's words", async () => {
  const h = setup({
    met: (socket) => {
      ready(socket);
      socket.says({ type: "error", message: "about: good morning" });
    },
  });
  await assert.rejects(h.provider.hearLive!({ ...live(), account: h.account }).then(allOf), {
    name: "SpeechError",
    code: "unreachable",
    detail: "error",
  });
});

test("a socket refused with a 400 is told apart from a wrong key", async () => {
  for (const [answer, code] of [
    [wrongKey, "key_rejected"],
    [() => Response.json({ data: [] }), "refused"],
  ] as const) {
    const h = setup({ met: (socket) => socket.refused(400), answer });
    await assert.rejects(h.provider.hearLive!({ ...live(), account: h.account }), {
      name: "SpeechError",
      code,
    });
    assert.deepEqual(
      h.requests.map(({ url }) => url),
      [`${base}/models`],
    );
  }
  const h = setup({ met: (socket) => socket.refused(429) });
  await assert.rejects(h.provider.hearLive!({ ...live(), account: h.account }), { code: "quota" });
  assert.equal(h.requests.length, 0);
});

test("hearing stops when it is no longer wanted", async () => {
  const controller = new AbortController();
  const h = setup({ met: ready });
  const words = await h.provider.hearLive!({
    ...live(),
    signal: controller.signal,
    account: h.account,
  });
  controller.abort();
  await assert.rejects(allOf(words), { name: "AbortError" });
  assert.equal(h.sockets[0]!.readyState, 3);
});

const file: RecordedFile = {
  mimeType: "audio/mp4",
  bytes: 5,
  read: () => soundOf(new TextEncoder().encode("sound")),
};
const recording = {
  model: HEARS,
  file,
  languages: [] as string[],
  words: [] as string[],
  speakers: false,
  signal,
};
const formOf = (request: VendorRequest) =>
  new Response(request.bytes as BodyInit, {
    headers: request.headers,
  }).formData();

test("a recording is put into words", async () => {
  let form!: FormData;
  const h = setup({
    answer: async (request) => {
      assert.equal(request.url, `${base}/stt`);
      form = await formOf(request);
      return Response.json({
        text: " Hola. ",
        language: "es-mx",
        duration: 1,
      });
    },
  });
  const words = await h.provider.hearFile!({
    ...recording,
    languages: ["en-US", "es"],
    words: ["Phi", "Athena"],
    account: h.account,
  });
  assert.deepEqual(words, { text: "Hola.", language: "es" });
  const fields = [...form];
  // The vendor may not read what comes after the sound.
  const [name, sound] = fields.pop()!;
  assert.equal(name, "file");
  assert.equal(await (sound as File).text(), "sound");
  assert.equal((sound as File).type, "audio/mp4");
  assert.deepEqual(fields, [
    ["model", HEARS],
    ["language", "en"],
    ["format", "true"],
    ["keyterm", "Phi"],
    ["keyterm", "Athena"],
    ["diarize", "false"],
  ]);
});

test("who said what, and when, is told by sentence", async () => {
  const word = (text: string, start: number, speaker: number) => ({
    text,
    start,
    end: start + 0.5,
    speaker,
  });
  const segments = async (...words: object[]) => {
    const h = setup({
      answer: async (request) => {
        assert.equal((await formOf(request)).get("diarize"), "true");
        return Response.json({ text: "…", language: "", words });
      },
    });
    const { segments } = await h.provider.hearFile!({
      ...recording,
      speakers: true,
      account: h.account,
    });
    return segments;
  };
  assert.deepEqual(
    await segments(
      word("Hello", 0, 0),
      word("there.", 1, 0),
      word("Well,", 2, 0),
      word("Yes?", 3, 1),
    ),
    [
      { start: 0, end: 1.5, text: "Hello there.", speaker: "speaker_0" },
      { start: 2, end: 2.5, text: "Well,", speaker: "speaker_0" },
      { start: 3, end: 3.5, text: "Yes?", speaker: "speaker_1" },
    ],
  );
  assert.deepEqual(await segments(word("你", 0, 0), word("好。", 1, 0)), [
    { start: 0, end: 1.5, text: "你好。", speaker: "speaker_0" },
  ]);
  assert.deepEqual(await segments(), []);
});

const say = {
  model: SPEAKS,
  text: "Good morning.",
  voice: "eve",
  languages: [] as string[],
  signal,
};
async function spoken(call: Partial<typeof say> & object) {
  let body: any;
  const h = setup({
    answer: (request) => {
      assert.equal(request.url, `${base}/tts`);
      body = request.json();
      return new Response(new Uint8Array([1, 2, 3, 4]));
    },
  });
  const sound = await h.provider.speak!({
    ...say,
    ...call,
    account: h.account,
  });
  assert.deepEqual(await allOf(sound), [new Uint8Array([1, 2, 3, 4])]);
  return body;
}

test("a sentence is spoken in the voice asked for", async () => {
  const body = {
    text: say.text,
    voice_id: "eve",
    language: "auto",
    output_format: { codec: "pcm", sample_rate: 24_000 },
  };
  assert.deepEqual(await spoken({}), body);
  // The vendor has no field for a direction: in the text it may be read aloud.
  assert.deepEqual(await spoken({ speed: 1.2, direction: "warmly" } as object), {
    ...body,
    speed: 1.2,
  });
});

test("sound is handed on before all of it is made", async () => {
  let vendor!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => void (vendor = controller),
  });
  const h = setup({ answer: () => new Response(body) });
  const sound = await h.provider.speak!({ ...say, account: h.account });
  vendor.enqueue(new Uint8Array([1, 2]));
  const { value } = await sound.getReader().read();
  assert.deepEqual(value, new Uint8Array([1, 2]));
});

test("a language is named when there is no doubt which one it is", async () => {
  const named = async (...languages: string[]) => (await spoken({ languages })).language;
  assert.equal(await named("en-US", "en-GB"), "en");
  assert.equal(await named("zh-Hans-CN"), "zh");
  assert.equal(await named("es-MX"), "es-MX");
  assert.equal(await named("zh-CN", "en-US"), "auto");
  // The vendor wants to know which Spanish, and does not list Swedish.
  assert.equal(await named("es"), "auto");
  assert.equal(await named("sv"), "auto");
});

test("a text that looks like the vendor's tags is said, not acted", async () => {
  const { text } = await spoken({
    text: "Type [pause] or <whisper>this</whisper>, see [1], a < b.",
  });
  assert.equal(text, "Type (pause) or (whisper)this(/whisper), see [1], a < b.");
});

test("what the vendor refuses is told in Athena's words", async () => {
  const error = "about: good morning";
  for (const [answer, code] of [
    [() => Response.json({ error }, { status: 404 }), "unsupported"],
    [() => Response.json({ error }, { status: 400 }), "refused"],
    [wrongKey, "key_rejected"],
    [() => Response.json({ error }, { status: 401 }), "key_rejected"],
    [() => Response.json({ error }, { status: 429 }), "quota"],
    [() => Response.json({ error }, { status: 503 }), "unreachable"],
  ] as const) {
    const h = setup({ answer });
    const { account } = h;
    for (const work of [
      h.provider.speak!({ ...say, account }),
      h.provider.hearFile!({ ...recording, account }),
    ])
      await assert.rejects(work, (thrown: any) => {
        assert.equal(thrown.name, "SpeechError");
        assert.equal(thrown.code, code);
        assert.doesNotMatch(String(thrown.detail), /morning|Incorrect/);
        return true;
      });
  }
});

const voicesOf = async (own: () => Response) => {
  const h = setup({
    answer: ({ url }) => {
      if (url === `${base}/tts/voices`)
        return Response.json({
          voices: [{ voice_id: "ara", name: "Ara", language: "en" }, { name: "no id" }],
        });
      assert.equal(url, `${base}/custom-voices?limit=1000`);
      return own();
    },
  });
  return h.provider.voices!({ model: SPEAKS, signal, account: h.account });
};

test("the vendor's voices are listed, then those the person made", async () => {
  const voices = await voicesOf(() =>
    Response.json({
      voices: [
        {
          voice_id: "nlbqfwie",
          name: "Narrator",
          gender: "female",
          accent: "American",
          language: "en",
        },
        { voice_id: "abcdefgh", name: null, gender: "neutral" },
      ],
    }),
  );
  assert.deepEqual(voices, [
    // Every voice speaks every language, whatever the list says of it.
    { id: "ara", name: "Ara" },
    { id: "nlbqfwie", name: "Narrator", gender: "female" },
    { id: "abcdefgh", name: "abcdefgh" },
  ]);
});

test("without voices of one's own the vendor's are still there", async () => {
  const refused = (status: number) => () => Response.json({}, { status });
  for (const status of [403, 404]) assert.equal((await voicesOf(refused(status))).length, 1);
  await assert.rejects(voicesOf(refused(503)), { code: "unreachable" });
});

/** The models listed when the vendor answers `response`. */
function models(response: () => Response) {
  const h = setup();
  const provider = createXaiProvider({
    ...h.api,
    fetch: async (target) => (target === `${base}/models` ? response() : Response.json({})),
  });
  return provider.listModels!(h.account, { asked: true });
}

test("models are listed with what each can do, and once", async () => {
  const listed = await models(() =>
    Response.json({ data: [{ id: "grok-fixture" }, { id: HEARS }] }),
  ).catch((error: PartialModelCatalogError) => error.models);
  assert.deepEqual(
    listed.map(({ id, kinds }) => [id, kinds]),
    [
      ["grok-fixture", ["responses", "chat"]],
      [HEARS, ["hearLive", "hearFile"]],
      [SPEAKS, ["speak"]],
    ],
  );
  const [, hears, speaks] = listed.map((one) => one.capabilities.speech);
  assert.equal(hears?.hearLive?.partials, true);
  assert.equal(hears?.hearLive?.mixedLanguages, true);
  assert.equal(hears?.hearFile?.maxBytes, 500_000_000);
  assert.ok(hears?.hearFile?.languages?.includes("yue"));
  assert.equal(speaks?.speak?.streams, true);
  assert.deepEqual(speaks?.speak?.speed, { min: 0.7, max: 1.5 });
  assert.equal(speaks?.speak?.direction, undefined);
});

test("without the vendor's list, hearing and speaking can still be chosen", async () => {
  await assert.rejects(
    models(() => new Response("", { status: 500 })),
    (error: unknown) =>
      error instanceof PartialModelCatalogError &&
      error.lacks === "models" &&
      error.models.map(({ id }) => id).join() === `${HEARS},${SPEAKS}`,
  );
});
