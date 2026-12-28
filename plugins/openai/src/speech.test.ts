import assert from "node:assert/strict";
import { test } from "node:test";
import type { HearFileCall, HearLiveCall } from "@phi-ai/athena-plugin-sdk/model-provider";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { harness, KEY, type VendorRequest } from "../../../test-support/harness";
import {
  allOf,
  soundOf,
  vendorSockets,
  type VendorSocket,
} from "../../../test-support/vendor-socket";
import { createOpenAIProvider } from "./provider";

const base = "https://api.openai.com";
const LIVE = "gpt-live-transcribe";
const FILES = "gpt-transcribe";
const TRANSCRIPT = "conversation.item.input_audio_transcription";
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
      assert.ok(options.answer, request.url);
      return options.answer(request);
    },
    webSocket,
  });
  const provider = createOpenAIProvider(h.api);
  return {
    ...h,
    sockets,
    provider,
    hear: (call: Partial<HearLiveCall> = {}) =>
      provider.hearLive!({
        model: LIVE,
        audio: soundOf(new Uint8Array(32_000)),
        languages: [],
        words: [],
        signal,
        account: h.account,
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
        account: h.account,
        ...call,
      }),
  };
}

const met = (socket: VendorSocket) => {
  socket.open();
  socket.says({ type: "session.created", session: {} });
  socket.says({ type: "session.updated", session: {} });
};
/** A vendor that hears `transcript` in whatever it is sent. */
const hears = (transcript: string) => (socket: VendorSocket) => {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (JSON.parse(String(data)).type === "input_audio_buffer.commit")
      queueMicrotask(() => socket.says({ type: `${TRANSCRIPT}.completed`, transcript }));
  };
  met(socket);
};
const settled = () => new Promise(setImmediate);

test("speech is put into words while it is said", async () => {
  const h = setup();
  const heard = h.hear();
  while (!h.sockets.length) await settled();
  const socket = h.sockets[0]!;
  assert.equal(socket.url, "wss://api.openai.com/v1/realtime?intent=transcription");
  assert.equal(socket.headers.get("authorization"), `Bearer ${KEY}`);
  socket.open();
  socket.says({ type: "session.created", session: {} });
  await settled();
  assert.deepEqual(
    socket.said,
    [
      {
        type: "session.update",
        session: {
          type: "transcription",
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24_000 },
              transcription: { model: LIVE },
              turn_detection: null,
            },
          },
        },
      },
    ],
    "no sound goes before the vendor knows what it is",
  );
  socket.says({ type: "session.updated", session: {} });
  const words = allOf(await heard);
  await settled();
  const sound = socket.said.slice(1, -1);
  assert.ok(sound.every(({ type }) => type === "input_audio_buffer.append"));
  assert.equal(
    sound.reduce((all, one) => all + Buffer.from(one.audio, "base64").length, 0),
    48_000,
    "one second, at 24 kHz",
  );
  assert.deepEqual(socket.said.at(-1), { type: "input_audio_buffer.commit" });
  socket.says({ type: `${TRANSCRIPT}.delta`, delta: "Good" });
  socket.says({ type: `${TRANSCRIPT}.delta`, delta: " mor" });
  socket.says({ type: "input_audio_buffer.committed", item_id: "i" });
  socket.says({ type: `${TRANSCRIPT}.completed`, transcript: "Good morning." });
  assert.deepEqual(await words, [
    { type: "partial", text: "Good" },
    { type: "partial", text: "Good mor" },
    { type: "final", text: "Good morning." },
  ]);
});

test("a word too short to be taken is made longer with silence", async () => {
  const h = setup({ met: hears("Yes.") });
  const loud = new Uint8Array(new Int16Array(800).fill(9000).buffer);
  await allOf(await h.hear({ audio: soundOf(loud) }));
  const silence = h.sockets[0]!.said.at(-2);
  assert.equal(silence.type, "input_audio_buffer.append");
  assert.deepEqual(Buffer.from(silence.audio, "base64"), Buffer.alloc(2400));
});

test("languages and words are sent the way the vendor takes them", async () => {
  const asked = async (call: Partial<HearLiveCall>) => {
    const h = setup({ met: hears("") });
    await allOf(await h.hear(call));
    const { model: _, ...rest } = h.sockets[0]!.said[0].session.audio.input.transcription;
    return rest;
  };
  assert.deepEqual(await asked({ languages: ["zh-Hans-CN", "en-US", "en-GB"] }), {
    languages: ["zh-cn", "en"],
  });
  assert.deepEqual(await asked({ languages: ["zh-Hant", "zh-HK", "zh-SG"] }), {
    languages: ["zh-tw", "zh-hk", "zh"],
  });
  // It refuses everything for one code it does not know.
  assert.deepEqual(await asked({ languages: ["yue-Hant-HK", "haw"] }), {
    languages: ["yue"],
  });
  assert.deepEqual(await asked({ languages: ["haw"] }), {});
  assert.deepEqual(await asked({ words: ["Phi", "a<b", "c>d", "e\nf", " "] }), {
    keywords: ["Phi"],
  });
});

test("what goes wrong while hearing is told in Athena's words, without what was said", async () => {
  for (const [error, code, detail] of [
    [{ type: "invalid_request_error", code: "invalid_api_key" }, "key_rejected", "invalid_api_key"],
    [
      { type: "insufficient_quota", code: "credit_balance_exhausted" },
      "quota",
      "credit_balance_exhausted",
    ],
    [{ type: "server_error", code: null }, "unreachable", "server_error"],
    [{ type: "invalid_request_error", code: "invalid_value" }, "refused", "invalid_request_error"],
  ] as const) {
    const said = { ...error, message: "about: good morning" };
    const early = setup({
      met: (socket) => {
        socket.open();
        socket.says({ type: "error", error: said });
      },
    });
    await assert.rejects(early.hear(), { name: "SpeechError", code, detail });
    const late = setup({ met });
    const heard = await late.hear();
    late.sockets[0]!.says({ type: `${TRANSCRIPT}.failed`, error: said });
    await assert.rejects(allOf(heard), { name: "SpeechError", code, detail });
  }
});

test("a refused socket and a stop both end the hearing", async () => {
  const refused = setup({ met: (socket) => socket.refused(401) });
  await assert.rejects(refused.hear(), { code: "key_rejected" });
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

test("a recording is put into words", async () => {
  let form!: FormData;
  const h = setup({
    answer: async (request) => {
      assert.equal(request.url, `${base}/v1/audio/transcriptions`);
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
      form = await new Response(request.bytes as BodyInit, {
        headers: request.headers,
      }).formData();
      return Response.json({
        text: "Hi there.",
        languages: [{ code: "en" }, { code: "zh-cn" }],
      });
    },
  });
  assert.deepEqual(
    await h.hearFile({
      languages: ["zh-CN", "en-US"],
      words: ["Phi", "a<b", "Athena"],
    }),
    { text: "Hi there.", language: "en" },
  );
  const file = form.get("file") as File;
  assert.equal(await file.text(), "sound");
  assert.equal(file.name, "recording.mp4");
  assert.equal(file.type, "audio/mp4");
  form.delete("file");
  assert.deepEqual(
    [...form],
    [
      ["model", FILES],
      ["response_format", "json"],
      ["languages[]", "zh-cn"],
      ["languages[]", "en"],
      ["keywords[]", "Phi"],
      ["keywords[]", "Athena"],
    ],
  );
});

test("the vendor is told the file type by its name, and never a wrong one", async () => {
  const names: string[] = [];
  const h = setup({
    answer: async (request) => {
      names.push(/filename="([^"]+)"/.exec(request.body)![1]!);
      return Response.json({ text: "", languages: [] });
    },
  });
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/x-m4a",
    "audio/ogg; codecs=opus",
    "audio/x-wav",
    "audio/mpeg",
  ])
    assert.deepEqual(await h.hearFile({ file: recording(type) }), { text: "" });
  assert.deepEqual(
    names,
    ["webm", "m4a", "ogg", "wav", "mp3"].map((end) => `recording.${end}`),
  );
  await assert.rejects(h.hearFile({ file: recording("audio/amr") }), {
    code: "unsupported",
    detail: "audio/amr",
  });
  assert.equal(names.length, 5);
});

test("a recording that is refused is told by a code alone", async () => {
  for (const [status, error, code] of [
    [401, { code: "invalid_api_key" }, "key_rejected"],
    // Not the fault of the key, whatever the status says.
    [403, { code: "unsupported_country_region_territory" }, "refused"],
    [413, {}, "unsupported"],
    [429, { type: "insufficient_quota" }, "quota"],
    [503, { code: "server_is_overloaded" }, "unreachable"],
  ] as const) {
    const h = setup({
      answer: () =>
        Response.json({ error: { ...error, message: "about: good morning" } }, { status }),
    });
    await assert.rejects(h.hearFile(), (thrown: any) => {
      assert.equal(thrown.code, code);
      assert.ok(!JSON.stringify(thrown).includes("morning"));
      return true;
    });
  }
});

test("only models that hear and are here to stay are offered for it", async () => {
  const ids = [
    LIVE,
    FILES,
    "gpt-4o-transcribe-diarize",
    "whisper-1",
    "gpt-realtime-whisper",
    "gpt-4o-mini-tts",
  ];
  const h = setup({
    answer: ({ url }) =>
      url === `${base}/v1/models`
        ? Response.json({ data: ids.map((id) => ({ id })) })
        : new Response(null, { status: 503 }),
  });
  await assert.rejects(h.provider.listModels!(h.account), (error: unknown) => {
    assert.ok(error instanceof PartialModelCatalogError);
    assert.deepEqual(error.models.map(({ id }) => id).sort(), [...ids].sort());
    assert.deepEqual(
      error.models
        .filter(({ kinds }) => kinds?.length)
        .map(({ id, kinds, capabilities }) => [id, kinds, capabilities.speech]),
      [
        [LIVE, ["hearLive"], { hearLive: { partials: true, mixedLanguages: true } }],
        [FILES, ["hearFile"], { hearFile: { maxBytes: 25_000_000, speakersUpToSeconds: 0 } }],
      ],
    );
    return true;
  });
});
