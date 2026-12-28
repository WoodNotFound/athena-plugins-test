import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { ChannelContext, InboundEvent } from "@phi-ai/athena-plugin-sdk/im-channel";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { plugin } from "./index";

const TOKEN = "test-token-Fx9Qr7Lm2Vz";

/** Example Chat on this computer. No test asks the real one. */
async function platform(t: TestContext) {
  const updates: Array<{ id: number }> = [];
  const requests: Array<{ call: string; body: any }> = [];
  const waiting = new Set<() => void>();
  const state = { status: 200 };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, "http://localhost");
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return answer(401, {});
    if (state.status !== 200) return answer(state.status, {});
    if (url.pathname === "/v1/me")
      return answer(200, { id: "bot-1", name: "Athena", username: "athena" });
    if (url.pathname === "/v1/updates") {
      const after = Number(url.searchParams.get("after"));
      const next = () => updates.filter(({ id }) => id > after);
      if (!next().length)
        await new Promise<void>((resolve) => {
          waiting.add(resolve);
          req.socket.once("close", resolve);
        });
      return answer(state.status, { updates: next() });
    }
    if (url.pathname === "/v1/files/f1") return res.end("a picture");
    requests.push({
      call: `${req.method} ${url.pathname}`,
      body: req.headers["content-type"]?.startsWith("application/json") ? JSON.parse(body) : body,
    });
    answer(200, { id: `m${requests.length}` });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const wake = () => {
    for (const go of waiting) go();
    waiting.clear();
  };
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    happens(update: Record<string, unknown>) {
      updates.push({ id: updates.length + 1, ...update });
      wake();
    },
    /** What it answers from now on, the request that waits included. */
    answers(status: number) {
      state.status = status;
      wake();
    },
  };
}

/** The bot as Athena runs it. */
async function bot(t: TestContext, { base }: { base: string }, more: Partial<ChannelContext> = {}) {
  const { api, channels } = createTestApi({
    manifest: plugin.manifest,
    fetch: async () => assert.fail("a bot connects by itself"),
  });
  await plugin.activate(api);
  const driver = channels.get(plugin.manifest.id)!;
  const events: InboundEvent[] = [];
  const cursors: string[] = [];
  const reports: Array<Parameters<ChannelContext["report"]>[0]> = [];
  const { runtime, chatFor } = driver.create({
    bot: { id: "b1", displayName: "Athena", platformBotId: "bot-1" },
    secrets: { token: TOKEN },
    apiBase: base,
    handle: async (event) => void events.push(event),
    saveCursor: async (cursor) => void cursors.push(cursor),
    report: async (change) => void reports.push(change),
    ...more,
  });
  t.after(() => runtime.stop());
  return { driver, runtime, chatFor, events, cursors, reports };
}

async function until(check: () => boolean) {
  for (let n = 0; !check(); n += 1) {
    if (n > 300) throw new Error("it did not happen");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const words = (text: string, more: Record<string, unknown> = {}) => ({
  type: "message",
  chat: { id: "c42", direct: true },
  from: { id: "42", username: "me" },
  text,
  ...more,
});

test("the token is checked, and says which bot it is", async (t) => {
  const chat = await platform(t);
  const { driver } = await bot(t, chat);
  const inspect = (token: string) =>
    driver.inspect({
      secrets: { token },
      settings: {},
      apiBase: chat.base,
      signal: AbortSignal.timeout(5_000),
    });
  assert.deepEqual(await inspect(TOKEN), {
    platformBotId: "bot-1",
    username: "athena",
    displayName: "Athena",
  });
  await assert.rejects(inspect("another"), { code: "token_rejected" });
  chat.answers(503);
  await assert.rejects(inspect(TOKEN), { code: "platform_unreachable" });
});

test("what people write reaches Athena, with who wrote it and where", async (t) => {
  const chat = await platform(t);
  const { runtime, events, cursors, reports } = await bot(t, chat);
  runtime.start();
  chat.happens(
    words("look", {
      files: [{ id: "f1", name: "a.png", type: "image/png", size: 9 }],
    }),
  );
  chat.happens(
    words("hi all", {
      chat: { id: "group", direct: false },
      from: { id: "43", username: "me" },
    }),
  );
  await until(() => cursors.at(-1) === "2");
  const [first, second] = events;
  assert.partialDeepStrictEqual(first, {
    kind: "message",
    direct: true,
    userId: "42",
    chatId: "c42",
    text: "look",
    files: [{ name: "a.png", mediaType: "image/png", size: 9 }],
  });
  assert.ok(first?.kind === "message");
  assert.equal(Buffer.from(await first.files[0]!.download()).toString(), "a picture");
  // The same name, but somebody else, in a group. Athena decides on that.
  assert.partialDeepStrictEqual(second, {
    direct: false,
    userId: "43",
    chatId: "group",
  });
  assert.deepEqual(reports, [
    { status: "connecting", problem: null },
    { status: "running", problem: null },
  ]);
});

test("it goes on where it stopped, also when one message fails", async (t) => {
  const chat = await platform(t);
  for (const text of ["one", "two", "three"]) chat.happens(words(text));
  const heard: string[] = [];
  const { runtime, cursors } = await bot(t, chat, {
    bot: { id: "b1", displayName: "A", platformBotId: "bot-1", cursor: "1" },
    handle: async (event) => {
      if (event.kind === "message") heard.push(event.text);
      if (heard.length === 1) throw new Error("not this one");
    },
  });
  runtime.start();
  await until(() => cursors.length === 2);
  assert.deepEqual(heard, ["two", "three"]);
  assert.deepEqual(cursors, ["2", "3"]);
});

test("Athena's words, questions and files are sent to the chat", async (t) => {
  const chat = await platform(t);
  const { runtime, chatFor, events } = await bot(t, chat);
  const talk = chatFor("c42");
  assert.equal(talk.key, "b1:c42");
  const ref = await talk.send("Hello");
  await talk.edit(ref, "Hello, you");
  await talk.typing();
  const card = await talk.sendButtons("Archive it?", [{ label: "Yes", data: "d1" }]);
  runtime.start();
  chat.happens({
    type: "press",
    chat: { id: "c42", direct: true },
    from: { id: "42" },
    message: card,
    data: "d1",
  });
  await until(() => events.length === 1);
  const [press] = events;
  assert.partialDeepStrictEqual(press, {
    kind: "press",
    userId: "42",
    chatId: "c42",
    ref: card,
    data: "d1",
  });
  await talk.closeButtons(card, "Archived");
  await talk.sendFile({
    filename: "a.txt",
    mediaType: "text/plain",
    bytes: new TextEncoder().encode("in the file"),
  });
  const file = chat.requests.pop()!;
  assert.equal(file.call, "POST /v1/chats/c42/files");
  assert.match(file.body, /filename="a\.txt"[^]*in the file/);
  assert.deepEqual(chat.requests, [
    { call: "POST /v1/chats/c42/messages", body: { text: "Hello" } },
    { call: "PATCH /v1/messages/m1", body: { text: "Hello, you" } },
    { call: "POST /v1/chats/c42/typing", body: {} },
    {
      call: "POST /v1/chats/c42/messages",
      body: { text: "Archive it?", buttons: [{ label: "Yes", data: "d1" }] },
    },
    { call: "PATCH /v1/messages/m4", body: { text: "Archived", buttons: [] } },
  ]);
});

test("nothing is sent once the bot is stopped or its person unpaired", async (t) => {
  const chat = await platform(t);
  const { runtime, chatFor } = await bot(t, chat);
  const pairing = new AbortController();
  const talk = chatFor("c42", pairing.signal);
  pairing.abort();
  await assert.rejects(talk.send("to nobody"));
  runtime.start();
  await runtime.stop();
  await assert.rejects(chatFor("c42").send("too late"));
  assert.deepEqual(chat.requests, []);
});

test("a token that is no longer accepted is said, and not tried again", async (t) => {
  const chat = await platform(t);
  const { runtime, reports } = await bot(t, chat);
  runtime.start();
  await until(() => reports.length === 1);
  chat.answers(401);
  await until(() => reports.at(-1)?.status === "failed");
  const { problem } = reports.at(-1)!;
  assert.equal(problem, "example-401");
  assert.ok(plugin.manifest.contributes.imChannels![0].problems![problem]);
});
