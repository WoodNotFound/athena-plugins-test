import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginManifest } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  SpeechError,
  speechMatches,
  type RecordedFile,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { wavFile } from "../../../test-support/wav";
import manifest from "../athena-plugin.json";
import { createOpenAICompatibleProvider } from "./provider";

const KEY = "sk-Fx9Qr7Lm2Vz-real-key";
const signal = new AbortController().signal;
const instanceId = "server";

interface Request {
  url: string;
  headers: Headers;
  body: unknown;
}

function setup(answer: (request: Request) => Response) {
  const requests: Request[] = [];
  const { api, account, logs } = createTestApi({
    manifest: manifest as unknown as PluginManifest,
    instances: [
      {
        id: instanceId,
        contributionId: "openai-compatible",
        settings: { baseUrl: "https://speech.test/v1", format: "auto" },
        secrets: { apiKey: KEY },
      },
    ],
    fetch: async (target, init) => {
      const request = {
        url: String(target),
        headers: new Headers(init?.headers),
        body: init?.body,
      };
      requests.push(request);
      return answer(request);
    },
  });
  return {
    provider: createOpenAICompatibleProvider(api),
    account,
    logs,
    requests,
  };
}

const formOf = ({ headers, body }: Request) =>
  new Response(body as BodyInit, { headers }).formData();

/** All of a sound. */
const bytesOf = async (sound: ReadableStream<Uint8Array>) =>
  new Uint8Array(await new Response(sound as BodyInit).arrayBuffer());

const recording = (
  mimeType = "audio/webm;codecs=opus",
  bytes = new Uint8Array([1, 2, 3]),
): RecordedFile => ({
  mimeType,
  bytes: bytes.length,
  read: () => new Blob([bytes as BlobPart]).stream(),
});
const hearing = {
  model: "whisper",
  instanceId,
  file: recording(),
  languages: ["zh-CN"],
  words: ["Folio", "栗子"],
  speakers: false,
  signal,
};
const saying = {
  model: "tts",
  instanceId,
  text: "你好。",
  voice: "vivian",
  languages: ["zh-CN"],
  signal,
};
const refusedWith = (code: string) => (error: unknown) =>
  error instanceof SpeechError && error.code === code;

test("it hears recordings and speaks, and says so", () => {
  const { provider } = setup(() => Response.json({}));
  assert.ok(speechMatches(provider));
  const [declared] = manifest.contributes.providers;
  assert.deepEqual(declared!.supports, provider.supports);
  assert.ok(declared!.offers.includes("listen"));
  assert.ok(declared!.offers.includes("speech"));
});

test("a recording is sent as a file, with the language and the words", async () => {
  const h = setup(() => Response.json({ text: " 你好，栗子。 " }));
  const heard = await h.provider.hearFile!({ ...hearing, account: h.account });
  assert.deepEqual(heard, { text: "你好，栗子。" });
  const [request] = h.requests;
  assert.equal(request!.url, "https://speech.test/v1/audio/transcriptions");
  assert.equal(request!.headers.get("authorization"), `Bearer ${KEY}`);
  const form = await formOf(request!);
  assert.equal(form.get("model"), "whisper");
  assert.equal(form.get("response_format"), "json");
  assert.equal(form.get("language"), "zh");
  assert.equal(form.get("prompt"), "Folio, 栗子");
  const file = form.get("file") as File;
  assert.equal(file.name, "recording.webm");
  assert.equal(file.type, "audio/webm");
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3]);
});

test("of several languages none is named, and of many words the first", async () => {
  const h = setup(() => Response.json({ text: "" }));
  await h.provider.hearFile!({
    ...hearing,
    languages: ["zh-CN", "en-US"],
    words: Array.from({ length: 200 }, (_, i) => `word${i}`),
    account: h.account,
  });
  const form = await formOf(h.requests[0]!);
  assert.equal(form.get("language"), null);
  const prompt = String(form.get("prompt"));
  assert.ok(prompt.startsWith("word0, word1"));
  assert.ok(prompt.length <= 200);
});

test("what is not sound, or not an answer, is an error", async () => {
  const h = setup(() => Response.json({ message: "no" }));
  const hear = (patch: object) =>
    h.provider.hearFile!({ ...hearing, ...patch, account: h.account });
  await assert.rejects(hear({ file: recording("text/html") }), refusedWith("unsupported"));
  await assert.rejects(hear({ speakers: true }), refusedWith("unsupported"));
  assert.equal(h.requests.length, 0);
  await assert.rejects(hear({}), refusedWith("refused"));
});

test("speech comes as Athena's sound, whatever the server's rate", async () => {
  const h = setup(
    () =>
      new Response(
        wavFile(
          Array.from({ length: 4800 }, () => 1000),
          { rate: 48_000 },
        ) as BodyInit,
      ),
  );
  const sound = await bytesOf(
    await h.provider.speak!({ ...saying, speed: 1.2, account: h.account }),
  );
  assert.ok(Math.abs(sound.length / 2 - 2400) <= 2, `${sound.length}`);
  const [request] = h.requests;
  assert.equal(request!.url, "https://speech.test/v1/audio/speech");
  assert.deepEqual(JSON.parse(String(request!.body)), {
    model: "tts",
    input: "你好。",
    voice: "vivian",
    response_format: "wav",
    speed: 1.2,
  });
});

test("the voices are the server's, in each of the forms servers use", async () => {
  const names = async (voices: unknown) => {
    const h = setup(() => Response.json({ voices }));
    const found = await h.provider.voices!({
      model: "tts",
      instanceId,
      signal,
      account: h.account,
    });
    assert.equal(h.requests[0]!.url, "https://speech.test/v1/audio/voices");
    return found;
  };
  assert.deepEqual(await names(["vivian", "ryan"]), [
    { id: "vivian", name: "vivian" },
    { id: "ryan", name: "ryan" },
  ]);
  assert.deepEqual(await names([{ id: "af_heart", name: "Heart" }, { name: "amy" }, {}, 1]), [
    { id: "af_heart", name: "Heart" },
    { id: "amy", name: "amy" },
  ]);
});

test("a server that lists no voices speaks with its own", async () => {
  for (const answer of [
    () => new Response("", { status: 404 }),
    () => new Response("", { status: 405 }),
    () => Response.json({ voices: [] }),
  ]) {
    const h = setup(({ url }) =>
      url.endsWith("/audio/voices") ? answer() : new Response(wavFile([1, 2]) as BodyInit),
    );
    const call = { model: "tts", instanceId, signal, account: h.account };
    const [own, ...others] = await h.provider.voices!(call);
    assert.equal(own!.name, "Default");
    assert.deepEqual(others, []);
    await h.provider.speak!({ ...saying, ...call, voice: own!.id });
    assert.equal("voice" in JSON.parse(String(h.requests.at(-1)!.body)), false);
  }
});

test("a voice list that cannot be read is not taken for none", async () => {
  const h = setup(() => new Response("", { status: 500 }));
  await assert.rejects(
    h.provider.voices!({
      model: "tts",
      instanceId,
      signal,
      account: h.account,
    }),
    refusedWith("unreachable"),
  );
});

test("a refusal says what to do, and not what was said", async () => {
  for (const [status, code] of [
    [401, "key_rejected"],
    [429, "quota"],
    [404, "unsupported"],
    [400, "refused"],
  ] as const) {
    const h = setup(() => Response.json({ error: { message: "你好。" } }, { status }));
    await assert.rejects(
      h.provider.speak!({ ...saying, account: h.account }),
      (error: unknown) => refusedWith(code)(error) && !JSON.stringify(error).includes("你好"),
    );
  }
});
