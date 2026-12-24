import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  ChannelCheckError,
  type ChannelContext,
  type ImBotInfo,
  type InboundEvent,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { discordInviteUrl } from "./discord-api";
import { DISCORD_INTENTS, discordDriver } from "./discord-bot";
import { APP_ID, BOT_ID, FakeDiscord, TOKEN, until, type FakeConnection } from "./test-support";

const OWNER = "200000000000000001";
const DM = "300000000000000001";
const GUILD_CHANNEL = "300000000000000002";

type Report = Parameters<ChannelContext["report"]>[0];
type Patch = Omit<Report, "problem"> & { lastError?: string | null };
const patchOf = ({ problem, ...change }: Report): Patch => ({
  ...change,
  ...(problem !== undefined && { lastError: problem }),
});

function botRecord(): ImBotInfo {
  return {
    id: "bot-1",
    displayName: "Phi Bot",
    platformBotId: BOT_ID,
  };
}

function run(fake: FakeDiscord) {
  const events: InboundEvent[] = [];
  const patches: Patch[] = [];
  let bot = botRecord();
  const { runtime, chatFor } = discordDriver({
    timing: { invalidSessionWaitMs: 10 },
  }).create({
    bot,
    secrets: { token: TOKEN },
    apiBase: fake.base,
    handle: async (event) => {
      events.push(event);
    },
    saveCursor: async () => undefined,
    report: async (change) => {
      const patch = patchOf(change);
      patches.push(patch);
      bot = { ...bot, ...patch } as ImBotInfo;
    },
  });
  runtime.start();
  return { runtime, chatFor, events, patches, bot: () => bot };
}

async function readyConnection(fake: FakeDiscord, index = 0): Promise<FakeConnection> {
  const connection = await until(() => fake.connections[index], `connection ${index}`);
  await until(
    () => connection.received.some((packet) => packet.op === 2 || packet.op === 6),
    "identify or resume",
  );
  return connection;
}

function dm(fields: Record<string, unknown> = {}) {
  return {
    id: "400000000000000001",
    channel_id: DM,
    type: 0,
    author: { id: OWNER, username: "owner" },
    content: " hello ",
    attachments: [],
    ...fields,
  };
}

describe("discordDriver.inspect", () => {
  let fake: FakeDiscord;
  beforeEach(async () => {
    fake = await new FakeDiscord().listen();
  });
  afterEach(() => fake.close());

  it("says who the bot is, with its application id, using the Bot header", async () => {
    const identity = await discordDriver().inspect({
      signal: AbortSignal.timeout(5_000),
      secrets: { token: `Bot ${TOKEN}` },
      settings: {},
      apiBase: fake.base,
    });
    assert.deepEqual(identity, {
      platformBotId: BOT_ID,
      username: "phi-bot",
      displayName: "Phi Bot",
      settings: { applicationId: APP_ID },
    });
    const me = fake.requestsTo("GET", "/users/@me")[0]!;
    assert.equal(me.headers.authorization, `Bot ${TOKEN}`);
    assert.equal(fake.requestsTo("GET", "/oauth2/applications/@me").length, 1);
  });

  it("refuses a token of the wrong shape without calling Discord", async () => {
    await assert.rejects(
      discordDriver().inspect({
        signal: AbortSignal.timeout(5_000),
        secrets: { token: "123:abc" },
        settings: {},
        apiBase: fake.base,
      }),
      (error: unknown) => error instanceof ChannelCheckError && error.code === "invalid_token",
    );
    assert.equal(fake.requests.length, 0);
  });

  it("says token_rejected on 401 and platform_unreachable when Discord is away", async () => {
    fake.reply("GET /users/@me", {
      status: 401,
      body: { message: "401: Unauthorized", code: 0 },
    });
    await assert.rejects(
      discordDriver().inspect({
        signal: AbortSignal.timeout(5_000),
        secrets: { token: TOKEN },
        settings: {},
        apiBase: fake.base,
      }),
      (error: unknown) => error instanceof ChannelCheckError && error.code === "token_rejected",
    );
    const base = fake.base;
    await fake.close();
    await assert.rejects(
      discordDriver().inspect({
        signal: AbortSignal.timeout(5_000),
        secrets: { token: TOKEN },
        settings: {},
        apiBase: base,
      }),
      (error: unknown) =>
        error instanceof ChannelCheckError && error.code === "platform_unreachable",
    );
    fake = await new FakeDiscord().listen();
  });

  it("has no pairing link, and an invite link for a server", () => {
    assert.equal(discordDriver().pairingLink?.(botRecord(), "ABCDEFGHJK"), undefined);
    assert.equal(
      discordInviteUrl(APP_ID),
      `https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=bot&permissions=0`,
    );
    const { appLink } = discordDriver();
    assert.equal(
      appLink!({ ...botRecord(), settings: { applicationId: APP_ID } }),
      discordInviteUrl(APP_ID),
    );
    assert.equal(appLink!(botRecord()), undefined);
    assert.equal(appLink!({ ...botRecord(), settings: { applicationId: "1&x=2" } }), undefined);
  });
});

describe("the Discord runtime", () => {
  let fake: FakeDiscord;
  let bot: ReturnType<typeof run> | undefined;
  beforeEach(async () => {
    fake = await new FakeDiscord().listen();
  });
  afterEach(async () => {
    await bot?.runtime.stop();
    bot = undefined;
    await fake.close();
  });

  it("identifies with DM and message-content intents, beats, and is running after READY", async () => {
    // A beat whose ACK has not come by the next one reconnects; on a busy
    // machine 40 ms is too short for the fake's ACK.
    fake.heartbeatInterval = 500;
    bot = run(fake);
    const connection = await readyConnection(fake);
    const identify = connection.received.find((packet) => packet.op === 2)!;
    const d = identify.d as { token: string; intents: number };
    assert.equal(d.token, TOKEN);
    assert.equal(d.intents, (1 << 12) | (1 << 15));
    assert.equal(DISCORD_INTENTS, d.intents);
    await until(() => bot!.bot().status === "running", "running");
    await until(
      () => connection.received.filter((packet) => packet.op === 1).length >= 2,
      "two heartbeats",
      5_000,
    );
    const beats = connection.received.filter((packet) => packet.op === 1);
    // The beat carries the last sequence number seen (READY was 1).
    assert.equal(beats.at(-1)!.d, 1);
    assert.equal(connection.url, "/gateway?v=10&encoding=json");
    assert.equal(fake.requestsTo("GET", "/gateway/bot").length, 1);
  });

  it("reads a DM as direct, a guild message as not direct, and drops its own messages", async () => {
    bot = run(fake);
    const connection = await readyConnection(fake);
    connection.dispatch("MESSAGE_CREATE", dm());
    connection.dispatch(
      "MESSAGE_CREATE",
      dm({
        id: "400000000000000002",
        guild_id: "600000000000000001",
        channel_id: GUILD_CHANNEL,
      }),
    );
    connection.dispatch(
      "MESSAGE_CREATE",
      dm({
        id: "400000000000000003",
        author: { id: BOT_ID, username: "phi-bot", bot: true },
      }),
    );
    connection.dispatch("MESSAGE_CREATE", dm({ id: "400000000000000004", content: "last" }));
    await until(() => bot!.events.length >= 3, "three events");
    const [direct, guild, last] = bot.events;
    assert.deepEqual(direct, {
      kind: "message",
      direct: true,
      userId: OWNER,
      chatId: DM,
      username: "owner",
      text: "hello",
      files: [],
    });
    assert.equal(guild?.kind === "message" && guild.direct, false);
    assert.equal(guild?.kind === "message" && guild.chatId, GUILD_CHANNEL);
    assert.equal(last?.kind === "message" && last.text, "last");
    assert.equal(bot.events.length, 3);
  });

  it("downloads an attachment without the token, and flags a voice message", async () => {
    bot = run(fake);
    const connection = await readyConnection(fake);
    connection.dispatch(
      "MESSAGE_CREATE",
      dm({
        content: "",
        attachments: [
          {
            id: "700000000000000001",
            filename: "photo.png",
            content_type: "image/png",
            size: 12,
            url: `${fake.origin}/attachments/1/photo.png`,
          },
        ],
      }),
    );
    connection.dispatch(
      "MESSAGE_CREATE",
      dm({
        id: "400000000000000009",
        content: "",
        flags: 8192,
        attachments: [
          {
            id: "700000000000000002",
            filename: "voice-message.ogg",
            content_type: "audio/ogg",
            size: 2048,
            url: `${fake.origin}/attachments/2/voice-message.ogg`,
          },
        ],
      }),
    );
    await until(() => bot!.events.length >= 2, "two events");
    const photo = bot.events[0]!;
    assert.ok(photo.kind === "message");
    const file = photo.files[0]!;
    assert.equal(file.name, "photo.png");
    assert.equal(file.mediaType, "image/png");
    assert.equal(file.size, 12);
    assert.equal(file.voice, undefined);
    const bytes = await file.download();
    assert.equal(new TextDecoder().decode(bytes), "bytes of /attachments/1/photo.png");
    const download = fake.requestsTo("GET", "/attachments/1/")[0]!;
    assert.equal(download.headers.authorization, undefined);

    const voice = bot.events[1]!;
    assert.ok(voice.kind === "message");
    assert.equal(voice.files[0]!.voice, true);
    assert.equal(voice.files[0]!.mediaType, "audio/ogg");
  });

  it("turns a button press into a press, answered at once with a deferred update", async () => {
    bot = run(fake);
    const connection = await readyConnection(fake);
    connection.dispatch("INTERACTION_CREATE", {
      id: "800000000000000001",
      application_id: APP_ID,
      type: 3,
      token: "interaction-token_1",
      channel_id: DM,
      user: { id: OWNER, username: "owner" },
      message: { id: "500000000000000001", channel_id: DM },
      data: { custom_id: "c:card1:0", component_type: 2 },
    });
    await until(() => bot!.events.length >= 1, "press");
    const press = bot.events[0]!;
    assert.ok(press.kind === "press");
    assert.equal(press.userId, OWNER);
    assert.equal(press.chatId, DM);
    assert.equal(press.ref, "500000000000000001");
    assert.equal(press.data, "c:card1:0");
    const callback = await until(
      () =>
        fake.requestsTo("POST", "/interactions/800000000000000001/interaction-token_1/callback")[0],
      "callback",
    );
    assert.deepEqual(callback.json, { type: 6 });
    assert.equal(callback.headers.authorization, undefined);
    await press.ack("You chose Yes");
    // Already answered: the ack sends nothing more.
    assert.equal(fake.requestsTo("POST", "/interactions/").length, 1);

    // A guild member's press reads the user from `member`.
    connection.dispatch("INTERACTION_CREATE", {
      id: "800000000000000002",
      application_id: APP_ID,
      type: 3,
      token: "t2",
      guild_id: "600000000000000001",
      channel_id: GUILD_CHANNEL,
      member: { user: { id: OWNER, username: "owner" } },
      message: { id: "500000000000000002" },
      data: { custom_id: "x" },
    });
    await until(() => bot!.events.length >= 2, "guild press");
    assert.equal((bot.events[1] as { userId: string }).userId, OWNER);
  });

  it("resumes the session after op 7, with the session id and last sequence", async () => {
    bot = run(fake);
    const first = await readyConnection(fake);
    first.dispatch("MESSAGE_CREATE", dm());
    await until(() => bot!.events.length === 1, "message");
    first.send({ op: 7 });
    const second = await readyConnection(fake, 1);
    assert.equal(second.url, "/gateway/resume?v=10&encoding=json");
    const resume = second.received.find((packet) => packet.op === 6)!;
    assert.deepEqual(resume.d, {
      token: TOKEN,
      session_id: "session-1",
      seq: 2,
    });
    assert.equal(
      second.received.some((packet) => packet.op === 2),
      false,
    );
    // It dialled the resume URL READY gave, not the gateway again.
    assert.equal(fake.requestsTo("GET", "/gateway/bot").length, 1);
    second.dispatch("MESSAGE_CREATE", dm({ id: "400000000000000005", content: "after" }));
    await until(() => bot!.events.length === 2, "message after resume");
    assert.equal(bot.bot().status, "running");
  });

  it("identifies afresh after an invalid session that cannot be resumed", async () => {
    bot = run(fake);
    const first = await readyConnection(fake);
    first.send({ op: 9, d: false });
    const second = await readyConnection(fake, 1);
    assert.equal(
      second.received.some((packet) => packet.op === 2),
      true,
    );
    assert.equal(
      second.received.some((packet) => packet.op === 6),
      false,
    );
  });

  it("reconnects when a heartbeat goes unacknowledged", async () => {
    fake.ackHeartbeats = false;
    bot = run(fake);
    await readyConnection(fake);
    await readyConnection(fake, 1);
    assert.ok(fake.connections[1]!.received.some((packet) => packet.op === 6));
  });

  it("stops with a failed status on close 4004, and on 4014", async () => {
    bot = run(fake);
    const connection = await readyConnection(fake);
    connection.socket.close(4004, "Authentication failed");
    await until(() => bot!.bot().status === "failed", "failed");
    assert.equal(bot.bot().lastError, "discord-4004");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(fake.connections.length, 1);
    await bot.runtime.stop();

    bot = run(fake);
    const next = await readyConnection(fake, 1);
    next.socket.close(4014, "Disallowed intent(s)");
    await until(() => bot!.bot().lastError === "discord-4014", "4014");
    assert.equal(bot.bot().status, "failed");
  });

  it("stops quickly while connected", async () => {
    bot = run(fake);
    await readyConnection(fake);
    const started = Date.now();
    await bot.runtime.stop();
    assert.ok(Date.now() - started < 500, `stop took ${Date.now() - started} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fake.connections.length, 1);
    assert.equal(fake.connections[0]!.socket.readyState, 3);
  });
});

describe("DiscordChat", () => {
  let fake: FakeDiscord;
  let bot: ReturnType<typeof run>;
  beforeEach(async () => {
    fake = await new FakeDiscord().listen();
    bot = run(fake);
  });
  afterEach(async () => {
    await bot.runtime.stop();
    await fake.close();
  });

  it("sends, edits and types in the channel, never mentioning anyone", async () => {
    const chat = bot.chatFor(DM);
    assert.equal(chat.key, `bot-1:${DM}`);
    assert.equal(chat.textLimit, 1900);
    const ref = await chat.send("x".repeat(2500));
    const sent = fake.requestsTo("POST", `/channels/${DM}/messages`)[0]!;
    assert.equal(sent.headers.authorization, `Bot ${TOKEN}`);
    const body = sent.json as { content: string; allowed_mentions: unknown };
    assert.equal(body.content.length, 1900);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    assert.equal(typeof ref, "string");

    await chat.edit(ref, "edited");
    const edit = fake.requestsTo("PATCH", `/channels/${DM}/messages/${String(ref)}`)[0]!;
    assert.deepEqual(edit.json, {
      content: "edited",
      allowed_mentions: { parse: [] },
    });

    await chat.typing();
    assert.equal(fake.requestsTo("POST", `/channels/${DM}/typing`).length, 1);
  });

  it("sends buttons in rows of five and closes them", async () => {
    const chat = bot.chatFor(DM);
    const buttons = Array.from({ length: 7 }, (_, index) => ({
      label: index === 0 ? "L".repeat(100) : `Option ${index}`,
      data: `c:card:${index}`,
    }));
    const ref = await chat.sendButtons("Pick one", buttons);
    const sent = fake.requestsTo("POST", `/channels/${DM}/messages`)[0]!;
    const body = sent.json as {
      content: string;
      components: Array<{
        type: number;
        components: Array<Record<string, unknown>>;
      }>;
    };
    assert.equal(body.content, "Pick one");
    assert.equal(body.components.length, 2);
    assert.equal(body.components[0]!.type, 1);
    assert.equal(body.components[0]!.components.length, 5);
    assert.equal(body.components[1]!.components.length, 2);
    const first = body.components[0]!.components[0]!;
    assert.equal(first.type, 2);
    assert.equal(first.style, 1);
    assert.equal(first.custom_id, "c:card:0");
    assert.equal((first.label as string).length, 80);
    assert.equal(body.components[0]!.components[1]!.style, 2);

    await chat.closeButtons(ref, "You chose Option 1");
    const close = fake.requestsTo("PATCH", `/channels/${DM}/messages/${String(ref)}`)[0]!;
    assert.deepEqual(close.json, {
      content: "You chose Option 1",
      allowed_mentions: { parse: [] },
      components: [],
    });
  });

  it("uploads a file as multipart with payload_json", async () => {
    const chat = bot.chatFor(DM);
    await chat.sendFile({
      filename: "report.pdf",
      mediaType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.7"),
    });
    const upload = fake.requestsTo("POST", `/channels/${DM}/messages`)[0]!;
    assert.match(String(upload.headers["content-type"]), /^multipart\/form-data/);
    const form = await new Request("http://local/", {
      method: "POST",
      headers: { "content-type": String(upload.headers["content-type"]) },
      body: new Uint8Array(upload.raw),
    }).formData();
    assert.deepEqual(JSON.parse(String(form.get("payload_json"))), {
      allowed_mentions: { parse: [] },
      attachments: [{ id: 0, filename: "report.pdf" }],
    });
    const file = form.get("files[0]") as File;
    assert.equal(file.name, "report.pdf");
    assert.equal(file.type, "application/pdf");
    assert.equal(await file.text(), "%PDF-1.7");
  });

  it("waits out one 429 and tries again", async () => {
    const chat = bot.chatFor(DM);
    fake.reply(`POST /channels/${DM}/messages`, {
      status: 429,
      body: {
        message: "You are being rate limited.",
        retry_after: 0.05,
        global: false,
      },
    });
    await chat.send("hi");
    assert.equal(fake.requestsTo("POST", `/channels/${DM}/messages`).length, 2);

    fake.reply(`POST /channels/${DM}/messages`, {
      status: 429,
      body: { retry_after: 0.01 },
    });
    fake.reply(`POST /channels/${DM}/messages`, {
      status: 429,
      body: { retry_after: 0.01 },
    });
    await assert.rejects(chat.send("again"), /discord-429/);
  });

  it("refuses a chat id that is not a Discord id", async () => {
    await assert.rejects(bot.chatFor("../users/@me").send("hi"), /Invalid Discord channel id/);
  });
});
