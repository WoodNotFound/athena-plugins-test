import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  escapeSlack,
  readSlackAction,
  readSlackEvent,
  slackFiles,
  slackText,
  slackThreadContext,
  THREAD_CONTEXT_INTRO,
  THREAD_CONTEXT_LATEST,
  THREAD_CONTEXT_TOTAL_CHARS,
} from "./inbound";
import { SlackApi, type SlackEventPayload, type SlackThreadMessage } from "./slack-api";

/**
 * A Slack whose `conversations.replies` lists `messages`, `pageSize` a page
 * (the cursor is the next page's offset); records each call.
 */
function threadApi(messages: SlackThreadMessage[], pageSize = 200) {
  const calls: Array<{ method: string; params: Record<string, string> }> = [];
  const api = new SlackApi({
    botToken: "xoxb-1111-2222-abcdef",
    baseUrl: "http://slack.test/api",
    fetch: async (url, init) => {
      const params = Object.fromEntries(new URLSearchParams(String((init as RequestInit).body)));
      calls.push({
        method: new URL(String(url)).pathname.split("/").pop()!,
        params,
      });
      const from = Number(params.cursor ?? 0);
      const next = from + pageSize;
      return new Response(
        JSON.stringify({
          ok: true,
          messages: messages.slice(from, next),
          ...(next < messages.length
            ? {
                has_more: true,
                response_metadata: { next_cursor: String(next) },
              }
            : {}),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  return { api, calls };
}

const api = new SlackApi({
  botToken: "xoxb-1111-2222-abcdef",
  baseUrl: "http://127.0.0.1:9/api",
});

function message(event: Record<string, unknown>): SlackEventPayload {
  return {
    type: "event_callback",
    event_id: "Ev1",
    event: {
      type: "message",
      channel: "D1",
      channel_type: "im",
      user: "U1",
      text: "hi",
      ...event,
    },
  };
}

describe("slackText", () => {
  it("turns Slack's markup back into what was typed", () => {
    assert.equal(slackText("a &lt;b&gt; &amp;amp; c"), "a <b> &amp; c");
    assert.equal(slackText("hey <@U123> in <#C1|general>"), "hey @U123 in #general");
    assert.equal(slackText("<!here> <!subteam^S1|@devs>"), "@here @devs");
    assert.equal(
      slackText("see <https://x.test/a|the doc> or <https://x.test/b>"),
      "see the doc (https://x.test/a) or https://x.test/b",
    );
    assert.equal(slackText("<mailto:a@b.test|a@b.test>"), "a@b.test");
    assert.equal(slackText(undefined), "");
  });

  it("escapes the three control characters", () => {
    assert.equal(escapeSlack("<!channel> & <@U1>"), "&lt;!channel&gt; &amp; &lt;@U1&gt;");
  });
});

describe("readSlackEvent", () => {
  it("reads a person's DM as direct, with the user's handle when Slack gives it", () => {
    assert.deepEqual(readSlackEvent(message({ user_profile: { name: "ada" } }), api, "UBOT"), {
      kind: "message",
      direct: true,
      userId: "U1",
      chatId: "D1",
      username: "ada",
      text: "hi",
      files: [],
    });
  });

  it("drops edits, deletions, bots, apps and the bot itself", () => {
    for (const event of [
      { subtype: "message_changed" },
      { subtype: "message_deleted" },
      { subtype: "bot_message" },
      { bot_id: "B1" },
      { app_id: "A1" },
      { user: "UBOT" },
      { user: undefined },
      { type: "app_mention" },
    ]) {
      assert.equal(readSlackEvent(message(event), api, "UBOT"), undefined, JSON.stringify(event));
    }
    assert.equal(readSlackEvent({ type: "app_rate_limited" }, api, "UBOT"), undefined);
  });

  it("says group and channel messages are not direct", () => {
    for (const channel_type of ["channel", "group", "mpim"]) {
      const event = readSlackEvent(message({ channel_type, channel: "C1" }), api, "UBOT");
      assert.equal(event?.kind === "message" && event.direct, false);
    }
  });
});

describe("a reply in a thread", () => {
  it("carries its thread as context; a new message and a thread's first one do not", async () => {
    const { api, calls } = threadApi([
      { ts: "100.000100", user: "U1", text: "did baseten answer?" },
      { ts: "100.000200", user: "UBOT", bot_id: "B1", text: "Not yet." },
      { ts: "100.000300", user: "U1", text: "?" },
    ]);
    const reply = readSlackEvent(
      message({ ts: "100.000300", thread_ts: "100.000100", text: "?" }),
      api,
      "UBOT",
    );
    assert.equal(reply?.kind, "message");
    assert.equal(reply?.kind === "message" && reply.thread, "100.000100");
    const context = reply?.kind === "message" ? await reply.context?.() : undefined;
    assert.deepEqual(context, {
      intro: THREAD_CONTEXT_INTRO,
      messages: [
        { fromBot: false, text: "did baseten answer?", files: [] },
        { fromBot: true, text: "Not yet.", files: [] },
      ],
      left: 0,
    });
    assert.deepEqual(calls, [
      {
        method: "conversations.replies",
        params: { channel: "D1", ts: "100.000100", limit: "200" },
      },
    ]);

    for (const event of [{ ts: "100.000100" }, { ts: "100.000100", thread_ts: "100.000100" }]) {
      const read = readSlackEvent(message(event), api, "UBOT");
      assert.equal(read?.kind === "message" && "context" in read, false, JSON.stringify(event));
    }
  });

  it("is what came before the reply, files included: none of it after, nothing empty", async () => {
    const { api } = threadApi([
      { ts: "9.000001", user: "U1", text: "first" },
      { ts: "10.000001", user: "UBOT", text: "" },
      {
        ts: "10.000002",
        bot_id: "B1",
        text: "",
        blocks: [{ type: "markdown", text: "drawn with blocks" }],
      },
      {
        ts: "10.000003",
        user: "U1",
        text: "",
        files: [
          {
            id: "F1",
            name: "notes.pdf",
            mimetype: "application/pdf",
            size: 3,
            url_private_download: "https://files.slack.test/F1",
          },
        ],
      },
      { ts: "10.000004", user: "U1", text: "the reply itself" },
      { ts: "10.000005", bot_id: "B1", text: "said later" },
    ]);
    const context = await slackThreadContext(api, {
      channel: "D1",
      thread: "9.000001",
      before: "10.000004",
      botUserId: "UBOT",
    });
    assert.deepEqual(
      context?.messages.map(({ fromBot, text, files }) => ({
        fromBot,
        text,
        files: files.map(({ name, mediaType, size, key }) => ({
          name,
          mediaType,
          size,
          key,
        })),
      })),
      [
        { fromBot: false, text: "first", files: [] },
        { fromBot: true, text: "drawn with blocks", files: [] },
        {
          fromBot: false,
          text: "",
          files: [
            {
              name: "notes.pdf",
              mediaType: "application/pdf",
              size: 3,
              key: "F1",
            },
          ],
        },
      ],
    );
    assert.equal(
      await slackThreadContext(api, {
        channel: "D1",
        thread: "9.000001",
        before: "9.000001",
        botUserId: "UBOT",
      }),
      undefined,
    );
  });

  it("keeps the thread's first message and the latest ones, reading page by page up to the reply", async () => {
    const messages = Array.from({ length: 260 }, (_, index) => ({
      ts: `200.${String(index + 1).padStart(6, "0")}`,
      user: "U1",
      text: `message ${index + 1}`,
    }));
    const { api, calls } = threadApi(messages, 100);
    const context = await slackThreadContext(api, {
      channel: "D1",
      thread: "200.000001",
      before: "200.000250",
      botUserId: "UBOT",
    });
    const shown = context!.messages.map((said) => Number(said.text.split(" ")[1]));
    assert.equal(shown.length, 1 + THREAD_CONTEXT_LATEST);
    assert.equal(shown[0], 1);
    assert.equal(shown[1], 150);
    assert.equal(shown.at(-1), 249);
    assert.equal(context!.left, 148);
    // The third page holds the reply: no page after it is read.
    assert.deepEqual(
      calls.map((call) => call.params.cursor),
      [undefined, "100", "200"],
    );
  });

  it("lets the oldest of the latest give way when their words grow too long", async () => {
    const long = "x".repeat(1500);
    const messages = Array.from({ length: 101 }, (_, index) => ({
      ts: `300.${String(index + 1).padStart(6, "0")}`,
      user: "U1",
      text: `message ${index + 1} ${long}`,
    }));
    const { api } = threadApi(messages);
    const context = await slackThreadContext(api, {
      channel: "D1",
      thread: "300.000001",
      before: "300.000101",
      botUserId: "UBOT",
    });
    const latest = context!.messages.slice(1);
    assert.ok(latest.reduce((n, said) => n + said.text.length, 0) <= THREAD_CONTEXT_TOTAL_CHARS);
    assert.equal(context!.messages[0]!.text.split(" ")[1], "1");
    assert.equal(latest.at(-1)!.text.split(" ")[1], "100");
    assert.ok(latest.length < 99);
    assert.equal(context!.left, 99 - latest.length);
  });
});

describe("slackFiles", () => {
  it("names files, keeps sizes, and tells a recorded clip from an uploaded song", () => {
    const files = slackFiles(api, [
      {
        id: "F1",
        name: "a.png",
        mimetype: "image/png",
        size: 3,
        url_private_download: "http://127.0.0.1:9/files-pri/a",
      },
      {
        id: "F2",
        mimetype: "audio/mpeg",
        url_private: "http://127.0.0.1:9/files-pri/b",
      },
      {
        id: "F3",
        mimetype: "audio/webm",
        audio_wave_samples: [1, 2],
        url_private: "http://127.0.0.1:9/files-pri/c",
      },
      { id: "F4", name: "gone" },
      { id: "F5", file_access: "check_file_info" },
    ]);
    assert.deepEqual(
      files.map(({ name, mediaType, size, voice }) => ({
        name,
        mediaType,
        size,
        voice,
      })),
      [
        { name: "a.png", mediaType: "image/png", size: 3, voice: undefined },
        {
          name: "file-2",
          mediaType: "audio/mpeg",
          size: undefined,
          voice: undefined,
        },
        {
          name: "voice-3.webm",
          mediaType: "audio/webm",
          size: undefined,
          voice: true,
        },
        {
          name: "file-5",
          mediaType: "application/octet-stream",
          size: undefined,
          voice: undefined,
        },
      ],
    );
  });
});

describe("readSlackAction", () => {
  it("hears only this bot's buttons", () => {
    const payload = {
      type: "block_actions",
      user: { id: "U1" },
      channel: { id: "D1" },
      message: { ts: "1.2" },
      actions: [{ type: "button", action_id: "other-0", value: "x" }],
    };
    assert.equal(readSlackAction(payload, api), undefined);
    assert.equal(readSlackAction({ ...payload, type: "view_submission" }, api), undefined);
    const press = readSlackAction(
      {
        ...payload,
        actions: [{ type: "button", action_id: "athena-0", value: "x" }],
      },
      api,
    );
    assert.equal(press?.kind === "press" && press.data, "x");
  });
});
