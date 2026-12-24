/**
 * The Slack channel against a fake Slack in this process: a `node:http`
 * server for the Web API, private files and uploads, and a `ws` server for
 * Socket Mode, driven through a real `slackDriver().create(...)` runtime.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  ChannelCheckError,
  type ChannelContext,
  type ImBotInfo,
  type InboundEvent,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { SLACK_MANIFEST } from "./manifest";
import { greeting, slackDriver, type SlackChat } from "./slack-bot";
import { APP_TOKEN, BOT_TOKEN, FakeSlack, SECRETS } from "./test-support";

async function waitFor<T>(read: () => T | undefined | false, ms = 2_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type Report = Parameters<ChannelContext["report"]>[0];
type Patch = Omit<Report, "problem"> & { lastError?: string | null };
const patchOf = ({ problem, ...change }: Report): Patch => ({
  ...change,
  ...(problem !== undefined && { lastError: problem }),
});

function botRecord(): ImBotInfo {
  return {
    id: "bot-1",
    displayName: "Athena",
    platformBotId: "UBOT",
  };
}

function dmEvent(eventId: string, fields: Record<string, unknown> = {}) {
  return {
    envelope_id: `env-${eventId}`,
    type: "events_api",
    accepts_response_payload: false,
    payload: {
      type: "event_callback",
      api_app_id: "A0001",
      team_id: "T0001",
      event_id: eventId,
      event: {
        type: "message",
        channel: "D0001",
        channel_type: "im",
        user: "U0042",
        text: "hello &lt;desk&gt;",
        ts: "1700000000.000001",
        ...fields,
      },
    },
  };
}

describe("slackDriver", () => {
  let slack: FakeSlack;
  let stops: Array<() => Promise<void>>;

  beforeEach(async () => {
    slack = new FakeSlack();
    await slack.listen();
    stops = [];
  });

  afterEach(async () => {
    for (const stop of stops) await stop();
    await slack.close();
  });

  function start(options: Parameters<typeof slackDriver>[0] = {}) {
    const events: InboundEvent[] = [];
    const patches: Patch[] = [];
    const { runtime, chatFor } = slackDriver(options).create({
      bot: botRecord(),
      secrets: SECRETS,
      apiBase: slack.apiBase,
      handle: async (event) => {
        events.push(event);
      },
      saveCursor: async () => {},
      report: async (change) => void patches.push(patchOf(change)),
    });
    runtime.start();
    stops.push(() => runtime.stop());
    const running = () => waitFor(() => patches.some((patch) => patch.status === "running"));
    return { runtime, chatFor, events, patches, running };
  }

  describe("inspect", () => {
    it("says who the bot is, with both tokens checked", async () => {
      const identity = await slackDriver().inspect({
        signal: AbortSignal.timeout(5_000),
        secrets: SECRETS,
        settings: {},
        apiBase: slack.apiBase,
      });
      assert.deepEqual(identity, {
        platformBotId: "UBOT",
        username: "athena",
        displayName: "Athena Desk",
        settings: { teamId: "T0001", teamName: "Acme", appId: "A0001" },
        transientSettings: ["contactEmail"],
      });
      assert.equal(slack.callsOf("auth.test")[0]?.auth, `Bearer ${BOT_TOKEN}`);
      assert.equal(slack.callsOf("apps.connections.open")[0]?.auth, `Bearer ${APP_TOKEN}`);
    });

    it("finds its app and the person named by email, keeping the email out of the settings", async () => {
      slack.queue("users.lookupByEmail", { ok: true, user: { id: "U0042" } });
      const identity = await slackDriver().inspect({
        signal: AbortSignal.timeout(5_000),
        secrets: SECRETS,
        settings: { contactEmail: " me@example.com " },
        apiBase: slack.apiBase,
      });
      assert.deepEqual(identity.settings, {
        teamId: "T0001",
        teamName: "Acme",
        appId: "A0001",
        contactUserId: "U0042",
      });
      assert.deepEqual(identity.transientSettings, ["contactEmail"]);
      assert.equal(slack.callsOf("users.lookupByEmail")[0]?.params.email, "me@example.com");
    });

    it("says so when no one in the workspace has that email", async () => {
      slack.queue("users.lookupByEmail", {
        ok: false,
        error: "users_not_found",
      });
      await assert.rejects(
        slackDriver().inspect({
          signal: AbortSignal.timeout(5_000),
          secrets: SECRETS,
          settings: { contactEmail: "nobody@example.com" },
          apiBase: slack.apiBase,
        }),
        (error: unknown) =>
          error instanceof ChannelCheckError && error.code === "contact_not_found",
      );
    });

    it("refuses tokens of the wrong shape without asking Slack", async () => {
      for (const secrets of [
        { botToken: APP_TOKEN, appToken: APP_TOKEN },
        { botToken: BOT_TOKEN, appToken: BOT_TOKEN },
        { botToken: BOT_TOKEN, appToken: "" },
      ]) {
        await assert.rejects(
          slackDriver().inspect({
            signal: AbortSignal.timeout(5_000),
            secrets,
            settings: {},
            apiBase: slack.apiBase,
          }),
          (error: unknown) => error instanceof ChannelCheckError && error.code === "invalid_token",
        );
      }
      assert.equal(slack.calls.length, 0);
    });

    it("says a token Slack refuses is rejected", async () => {
      slack.queue("auth.test", { ok: false, error: "invalid_auth" });
      await assert.rejects(
        slackDriver().inspect({
          signal: AbortSignal.timeout(5_000),
          secrets: SECRETS,
          settings: {},
          apiBase: slack.apiBase,
        }),
        (error: unknown) => error instanceof ChannelCheckError && error.code === "token_rejected",
      );
    });

    it("says an app token Slack refuses is rejected", async () => {
      slack.queue("apps.connections.open", {
        ok: false,
        error: "not_allowed_token_type",
      });
      await assert.rejects(
        slackDriver().inspect({
          signal: AbortSignal.timeout(5_000),
          secrets: SECRETS,
          settings: {},
          apiBase: slack.apiBase,
        }),
        (error: unknown) => error instanceof ChannelCheckError && error.code === "token_rejected",
      );
    });

    it("says Slack is unreachable on a network failure or a 5xx", async () => {
      slack.queue("auth.test", {
        status: 503,
        body: { ok: false, error: "service_unavailable" },
      });
      await assert.rejects(
        slackDriver().inspect({
          signal: AbortSignal.timeout(5_000),
          secrets: SECRETS,
          settings: {},
          apiBase: slack.apiBase,
        }),
        (error: unknown) =>
          error instanceof ChannelCheckError && error.code === "platform_unreachable",
      );
      await assert.rejects(
        slackDriver().inspect({
          signal: AbortSignal.timeout(5_000),
          secrets: SECRETS,
          settings: {},
          apiBase: "http://127.0.0.1:9/api",
        }),
        (error: unknown) =>
          error instanceof ChannelCheckError && error.code === "platform_unreachable",
      );
    });
  });

  describe("runtime", () => {
    it("connects, acks every envelope, and hears a DM once", async () => {
      const bot = start();
      await bot.running();
      assert.equal(bot.patches[0]?.status, "connecting");
      slack.push(dmEvent("Ev1"));
      // Slack's retry of the same event (a lost ack) is read once.
      slack.push({
        ...dmEvent("Ev1"),
        envelope_id: "env-Ev1-retry",
        retry_attempt: 1,
      });
      await waitFor(() => slack.acks.length === 2);
      await waitFor(() => bot.events.length === 1);
      assert.deepEqual(slack.acks, ["env-Ev1", "env-Ev1-retry"]);
      assert.deepEqual(bot.events, [
        {
          kind: "message",
          direct: true,
          userId: "U0042",
          chatId: "D0001",
          text: "hello <desk>",
          files: [],
          // A new DM message opens its own agent session thread.
          thread: "1700000000.000001",
        },
      ]);
    });

    it("says a channel message is not direct, and drops edits and the bot's own words", async () => {
      const bot = start();
      await bot.running();
      slack.push(dmEvent("Ev1", { channel: "C0001", channel_type: "channel" }));
      slack.push(dmEvent("Ev2", { subtype: "message_changed" }));
      slack.push(dmEvent("Ev3", { user: "UBOT" }));
      slack.push(dmEvent("Ev4", { bot_id: "B0002" }));
      slack.push(dmEvent("Ev5", { text: "last" }));
      await waitFor(() => bot.events.length === 2);
      await waitFor(() => slack.acks.length >= 5);
      assert.equal(slack.acks.length, 5);
      const [channel, last] = bot.events;
      assert.equal(channel?.kind === "message" && channel.direct, false);
      assert.equal(channel?.kind === "message" && channel.chatId, "C0001");
      assert.equal(last?.kind === "message" && last.text, "last");
    });

    it("downloads a DM's file with the bot token, and marks a recorded clip as voice", async () => {
      slack.files.set("/files-pri/T0001-F1/report.pdf", Buffer.from("%PDF-1"));
      slack.files.set("/files-pri/T0001-F2/clip.webm", Buffer.from("webm"));
      const bot = start();
      await bot.running();
      slack.push(
        dmEvent("Ev1", {
          subtype: "file_share",
          text: "",
          files: [
            {
              id: "F1",
              name: "report.pdf",
              mimetype: "application/pdf",
              size: 6,
              url_private_download: `${slack.origin}/files-pri/T0001-F1/report.pdf`,
            },
            {
              id: "F2",
              name: "clip.webm",
              mimetype: "video/webm",
              subtype: "slack_audio",
              url_private_download: `${slack.origin}/files-pri/T0001-F2/clip.webm`,
            },
          ],
        }),
      );
      const event = await waitFor(() => bot.events[0]);
      assert.equal(event.kind, "message");
      if (event.kind !== "message") return;
      const [pdf, clip] = event.files;
      assert.equal(pdf?.name, "report.pdf");
      assert.equal(pdf?.mediaType, "application/pdf");
      assert.equal(pdf?.size, 6);
      assert.equal(pdf?.voice, undefined);
      assert.equal(Buffer.from(await pdf!.download()).toString(), "%PDF-1");
      assert.equal(clip?.voice, true);
      assert.equal(clip?.mediaType, "audio/webm");
      assert.equal(Buffer.from(await clip!.download()).toString(), "webm");
      assert.deepEqual(slack.fileAuth, [`Bearer ${BOT_TOKEN}`, `Bearer ${BOT_TOKEN}`]);
    });

    it("never sends the bot token to a file host that is not Slack's", async () => {
      const bot = start();
      await bot.running();
      slack.push(
        dmEvent("Ev1", {
          subtype: "file_share",
          files: [
            {
              id: "F1",
              name: "x",
              url_private_download: "http://198.51.100.7/files-pri/x",
            },
          ],
        }),
      );
      const event = await waitFor(() => bot.events[0]);
      assert.ok(event.kind === "message");
      await assert.rejects(event.files[0]!.download(), /slack-unsafe-url/);
    });

    it("turns a press on its own button into a press, with a notice only the presser sees", async () => {
      const bot = start();
      await bot.running();
      slack.push({
        envelope_id: "env-press",
        type: "interactive",
        payload: {
          type: "block_actions",
          api_app_id: "A0001",
          user: { id: "U0042", username: "me" },
          channel: { id: "D0001" },
          container: {
            type: "message",
            message_ts: "1700000000.000200",
            channel_id: "D0001",
          },
          message: { ts: "1700000000.000200", user: "UBOT" },
          actions: [
            {
              type: "button",
              action_id: "athena-1",
              block_id: "b",
              value: "nonce:allow",
            },
          ],
        },
      });
      const event = await waitFor(() => bot.events[0]);
      await waitFor(() => slack.acks.length > 0);
      assert.deepEqual(slack.acks, ["env-press"]);
      assert.equal(event.kind, "press");
      if (event.kind !== "press") return;
      assert.equal(event.userId, "U0042");
      assert.equal(event.chatId, "D0001");
      assert.equal(event.ref, "1700000000.000200");
      assert.equal(event.data, "nonce:allow");
      await event.ack();
      assert.equal(slack.callsOf("chat.postEphemeral").length, 0);
      await event.ack("Chosen: <Allow>");
      assert.deepEqual(slack.callsOf("chat.postEphemeral")[0]?.params, {
        channel: "D0001",
        user: "U0042",
        text: "Chosen: &lt;Allow&gt;",
        link_names: "false",
      });
    });

    it("reconnects with a fresh URL when Slack says disconnect", async () => {
      const bot = start();
      await bot.running();
      slack.push({ type: "disconnect", reason: "refresh_requested" });
      await waitFor(() => slack.sockets.length === 2);
      await waitFor(() => slack.callsOf("apps.connections.open").length === 2);
      slack.push(dmEvent("Ev9"));
      await waitFor(() => bot.events.length === 1);
      assert.equal(slack.callsOf("auth.test").length, 1);
    });

    it("drops a socket that answers no ping, and connects again", async () => {
      slack.autoPong = false;
      const bot = start({ pingIntervalMs: 30 });
      await bot.running();
      slack.autoPong = true;
      await waitFor(() => slack.sockets.length === 2, 4_000);
      await waitFor(() => bot.patches.some((patch) => patch.lastError === "slack-socket-silent"));
    });

    it("stops as slack-auth when a token is revoked", async () => {
      slack.queue("apps.connections.open", {
        ok: false,
        error: "token_revoked",
      });
      const bot = start();
      await waitFor(() => bot.patches.some((patch) => patch.status === "failed"));
      assert.deepEqual(bot.patches.at(-1), {
        status: "failed",
        lastError: "slack-auth",
      });
      assert.equal(slack.sockets.length, 0);
    });

    it("stops quickly, closing the socket", async () => {
      const bot = start();
      await bot.running();
      const started = Date.now();
      await bot.runtime.stop();
      assert.ok(Date.now() - started < 500);
      const ws = slack.sockets[0]!;
      await waitFor(() => ws.readyState === ws.CLOSED);
    });
  });

  describe("chat", () => {
    function chat(): SlackChat {
      const bot = start();
      return bot.chatFor("D0001") as SlackChat;
    }

    it("sends and edits Markdown as Slack renders it, as a stream does", async () => {
      const c = chat();
      assert.equal(c.textLimit, 3_500);
      assert.equal(c.key, "bot-1:D0001");
      const ref = await c.send("## Plan\n\n- **one**\n- `two`");
      const posted = slack.callsOf("chat.postMessage")[0]!;
      assert.match(String(ref), /^\d+\.\d+$/);
      assert.equal(posted.params.markdown_text, "## Plan\n\n- **one**\n- `two`");
      assert.equal(posted.params.text, undefined);
      assert.equal(posted.params.mrkdwn, undefined);
      assert.equal(posted.params.link_names, "false");
      assert.equal(posted.params.channel, "D0001");
      assert.equal(posted.params.blocks, undefined);
      assert.equal(posted.auth, `Bearer ${BOT_TOKEN}`);
      await c.edit(ref, "<!channel> `<!here>` & <@U1>");
      assert.deepEqual(slack.callsOf("chat.update")[0]?.params, {
        channel: "D0001",
        ts: ref,
        // Slack reads these as mentions in Markdown, but not in code.
        markdown_text: "&lt;!channel> `<!here>` & &lt;@U1>",
        link_names: "false",
      });
      await c.typing();
    });

    it("draws buttons as blocks and takes them away", async () => {
      const c = chat();
      const ref = await c.sendButtons("Run this?", [
        { label: "Allow once", data: "n1:allow" },
        { label: "Deny", data: "n1:deny" },
      ]);
      const posted = slack.callsOf("chat.postMessage")[0]!;
      assert.equal(posted.params.text, "Run this?");
      assert.deepEqual(JSON.parse(posted.params.blocks!), [
        { type: "markdown", text: "Run this?" },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: "athena-0",
              text: { type: "plain_text", text: "Allow once", emoji: true },
              value: "n1:allow",
            },
            {
              type: "button",
              action_id: "athena-1",
              text: { type: "plain_text", text: "Deny", emoji: true },
              value: "n1:deny",
            },
          ],
        },
      ]);
      await c.closeButtons(ref, "Allowed once");
      const updated = slack.callsOf("chat.update")[0]!;
      assert.equal(updated.params.ts, ref);
      assert.deepEqual(JSON.parse(updated.params.blocks!), [
        { type: "markdown", text: "Allowed once" },
      ]);
    });

    it("uploads a file by the external upload flow", async () => {
      const c = chat();
      await c.sendFile({
        filename: "chart.png",
        mediaType: "image/png",
        bytes: new Uint8Array([137, 80, 78, 71]),
      });
      assert.deepEqual(slack.callsOf("files.getUploadURLExternal")[0]?.params, {
        filename: "chart.png",
        length: "4",
      });
      const upload = slack.uploads.get("/upload/v1/F1");
      assert.deepEqual([...(upload?.bytes ?? [])], [137, 80, 78, 71]);
      assert.equal(upload?.type, "image/png");
      const complete = slack.callsOf("files.completeUploadExternal")[0]!;
      assert.equal(complete.params.channel_id, "D0001");
      assert.deepEqual(JSON.parse(complete.params.files!), [{ id: "F1", title: "chart.png" }]);
    });

    it("does not share an uploaded file once the chat is no longer the bot's", async () => {
      const c = chat();
      await c.sendFile(
        {
          filename: "chart.png",
          mediaType: "image/png",
          bytes: new Uint8Array([1]),
        },
        // Paired until the bytes went up.
        { proceed: () => slack.uploads.size === 0 },
      );
      assert.equal(slack.uploads.size, 1);
      assert.equal(slack.callsOf("files.completeUploadExternal").length, 0);
    });

    it("stops waiting out a rate limit, and sends nothing, once the pairing ends", async () => {
      const bot = start();
      const pairing = new AbortController();
      const c = bot.chatFor("D0001", pairing.signal) as SlackChat;
      slack.queue("chat.postMessage", {
        status: 429,
        headers: { "retry-after": "30" },
        body: { ok: false, error: "ratelimited" },
      });
      const sending = c.send("private words").then(
        () => "sent",
        () => "stopped",
      );
      await waitFor(() => slack.callsOf("chat.postMessage").length === 1);
      pairing.abort();
      assert.equal(await sending, "stopped");
      assert.equal(slack.callsOf("chat.postMessage").length, 1);
      // The bot's own chats go on.
      await bot.chatFor("D0001").send("still here");
      assert.equal(slack.callsOf("chat.postMessage").length, 2);
    });

    it("waits out a rate limit once", async () => {
      const c = chat();
      slack.queue("chat.postMessage", {
        status: 429,
        headers: { "retry-after": "0" },
        body: { ok: false, error: "ratelimited" },
      });
      await c.send("again");
      assert.equal(slack.callsOf("chat.postMessage").length, 2);
    });
  });

  describe("agent sessions", () => {
    it("turns Slack's stop button into a stop for that session's thread", async () => {
      const bot = start();
      await bot.running();
      slack.push({
        envelope_id: "env-stop",
        type: "events_api",
        payload: {
          type: "event_callback",
          event_id: "EvStop",
          event: {
            type: "agent_session_stopped",
            channel: "D0001",
            user: "U0042",
            thread_ts: "1700000000.000001",
            streaming_message_ts: ["1700000000.000002"],
          },
        },
      });
      const event = await waitFor(() => bot.events[0]);
      assert.deepEqual(event, {
        kind: "stop",
        userId: "U0042",
        chatId: "D0001",
        thread: "1700000000.000001",
      });
    });

    it("answers in the session thread, shows Working once, and ends the session when settled", async () => {
      const bot = start();
      await bot.running();
      const chat = bot.chatFor("D0001").inThread!("1700000000.000001");
      assert.equal(chat.key, bot.chatFor("D0001").key);
      await chat.typing();
      await chat.typing();
      await chat.send("hi");
      await chat.settle!();
      const statuses = slack.callsOf("agents.sessions.setStatus");
      assert.deepEqual(
        statuses.map((c) => [c.params.channel_id, c.params.thread_ts, c.params.status]),
        [
          ["D0001", "1700000000.000001", "processing"],
          ["D0001", "1700000000.000001", "active"],
        ],
      );
      assert.equal(slack.callsOf("chat.postMessage")[0]!.params.thread_ts, "1700000000.000001");
      // The DM itself (cards, reports) has no session.
      await bot.chatFor("D0001").typing();
      assert.equal(slack.callsOf("agents.sessions.setStatus").length, 2);
    });

    it("streams a reply natively and leaves the session to the turn", async () => {
      slack.queue("chat.startStream", {
        ok: true,
        channel: "D0001",
        ts: "1700000000.000009",
      });
      const bot = start();
      await bot.running();
      const stream = bot.chatFor("D0001").inThread!("1700000000.000001").openStream!()!;
      stream.append("Hel");
      stream.append("lo ");
      await stream.finish("Hello **world**");
      const start_ = slack.callsOf("chat.startStream")[0]!;
      assert.equal(start_.params.thread_ts, "1700000000.000001");
      const appended = slack
        .callsOf("chat.appendStream")
        .map((c) => c.params.markdown_text)
        .join("");
      assert.equal(start_.params.markdown_text + appended, "Hello **world**");
      const stop = slack.callsOf("chat.stopStream")[0]!;
      assert.equal(stop.params.ts, "1700000000.000009");
      assert.equal(stop.params.session_status, "processing");
      assert.equal(slack.callsOf("chat.postMessage").length, 0);
    });

    it("closes a cancelled stream with what it showed, sending no waiting text", async () => {
      slack.queue("chat.startStream", {
        ok: true,
        channel: "D0001",
        ts: "1700000000.000010",
      });
      const bot = start();
      await bot.running();
      const stream = bot.chatFor("D0001").inThread!("1700000000.000001").openStream!()!;
      stream.append("Hello");
      await waitFor(() => slack.callsOf("chat.startStream").length === 1);
      stream.append(" and the rest");
      stream.cancel();
      await waitFor(() => slack.callsOf("chat.stopStream").length === 1);
      await stream.finish("Hello and the rest");
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(slack.callsOf("chat.appendStream").length, 0);
      const stop = slack.callsOf("chat.stopStream");
      assert.equal(stop.length, 1);
      assert.equal(stop[0]!.params.markdown_text, undefined);
      assert.equal(slack.callsOf("chat.postMessage").length, 0);
    });

    it("falls back to messages edited in place when Slack refuses the stream", async () => {
      slack.queue("chat.startStream", { ok: false, error: "not_allowed" });
      const bot = start();
      await bot.running();
      const stream = bot.chatFor("D0001").inThread!("1700000000.000001").openStream!()!;
      stream.append("Hello");
      await stream.finish("Hello world");
      const posted = slack.callsOf("chat.postMessage");
      const updated = slack.callsOf("chat.update");
      const shown = updated.at(-1)?.params.markdown_text ?? posted.at(-1)?.params.markdown_text;
      assert.equal(shown, "Hello world");
      assert.equal(posted[0]!.params.thread_ts, "1700000000.000001");
    });

    it("stops asking for a session status once Slack refuses one", async () => {
      slack.queue("agents.sessions.setStatus", {
        ok: false,
        error: "feature_disabled",
      });
      const bot = start();
      await bot.running();
      const first = bot.chatFor("D0001").inThread!("1700000000.000001");
      await first.typing();
      await first.settle!();
      await bot.chatFor("D0001").inThread!("1700000000.000005").typing();
      assert.equal(slack.callsOf("agents.sessions.setStatus").length, 1);
    });
  });

  it("offers an agent manifest with Socket Mode, a writable DM, the stop button and only the scopes used", () => {
    assert.equal(SLACK_MANIFEST.settings.socket_mode_enabled, true);
    assert.equal(SLACK_MANIFEST.settings.interactivity.is_enabled, true);
    assert.ok(SLACK_MANIFEST.features.agent_view.agent_description.length <= 300);
    assert.ok(SLACK_MANIFEST.features.agent_view.suggested_prompts.length <= 4);
    assert.equal(SLACK_MANIFEST.features.app_home.agent_tasks_enabled, false);
    assert.deepEqual(SLACK_MANIFEST.settings.event_subscriptions.bot_events, [
      "message.im",
      "app_home_opened",
      "agent_session_stopped",
    ]);
    assert.equal(SLACK_MANIFEST.features.app_home.messages_tab_enabled, true);
    assert.equal(SLACK_MANIFEST.features.app_home.messages_tab_read_only_enabled, false);
    assert.deepEqual([...SLACK_MANIFEST.oauth_config.scopes.bot].sort(), [
      "assistant:write",
      "chat:write",
      "files:read",
      "files:write",
      "im:history",
      "im:read",
      "im:write",
      "users:read",
      "users:read.email",
    ]);
    assert.match(SLACK_MANIFEST.features.bot_user.display_name, /^[a-z0-9._-]{1,80}$/);
  });

  it("writes the manifest of a person's own app, in their language", () => {
    const setup = slackDriver().setup!;
    const manifest = JSON.parse(
      setup({
        name: "  Chloé's 小栗 Desk Assistant of the whole team  ",
        color: "#2563EB",
        language: "zh_CN",
      }),
    );
    assert.deepEqual(manifest.display_information, {
      name: "Chloé's 小栗 Desk Assistant of the wh",
      description: "你自己的助手工作台，搬进了 Slack。只有你能用。",
      background_color: "#2563EB",
    });
    assert.equal(
      manifest.features.bot_user.display_name,
      "chloe-s-desk-assistant-of-the-whole-team",
    );
    assert.equal(manifest.features.agent_view.suggested_prompts[1].title, "总结一个文件");
    assert.match(manifest.features.agent_view.agent_description, /^你的助手/);
    assert.deepEqual(manifest.settings, SLACK_MANIFEST.settings);
    assert.deepEqual(manifest.oauth_config, SLACK_MANIFEST.oauth_config);

    const plain = JSON.parse(setup({ name: "小栗", color: "blue", language: "fr" }));
    assert.equal(plain.features.bot_user.display_name, "athena");
    assert.deepEqual(plain.display_information, {
      name: "小栗",
      description: "Your own assistant's Desk, in Slack. Only you can use it.",
      background_color: SLACK_MANIFEST.display_information.background_color,
    });
  });

  it("remembers its app when it connects, for a bot added before the app was read", async () => {
    // auth.test names bot B0001; bots.info answers its app (the fake's default).
    const bot = start();
    await bot.running();
    const remembered = await waitFor(() => bot.patches.find((patch) => patch.settings?.appId));
    assert.deepEqual(remembered.settings, { appId: "A0001" });
  });

  it("links to the app in its workspace once it knows the app", () => {
    assert.equal(slackDriver().pairingLink?.(botRecord(), "ABCDEFGHJK"), undefined);
    assert.equal(
      slackDriver().pairingLink?.(
        { ...botRecord(), settings: { appId: "A0001", teamId: "T0001" } },
        "ABCDEFGHJK",
      ),
      "https://slack.com/app_redirect?app=A0001&team=T0001",
    );
    assert.equal(
      slackDriver().pairingLink?.({ ...botRecord(), settings: { appId: "x&y" } }, "ABCDEFGHJK"),
      undefined,
    );
  });

  it("writes to its person first with the pairing code, and not without one", async () => {
    slack.queue("conversations.open", { ok: true, channel: { id: "D0042" } });
    const greeted = await slackDriver().greet!({
      bot: {
        ...botRecord(),
        displayName: "Athena · Wang",
        settings: { contactUserId: "U0042" },
      },
      secrets: SECRETS,
      apiBase: slack.apiBase,
      code: "ABCDEFGHJK",
      language: "en",
    });
    assert.equal(greeted, true);
    assert.equal(slack.callsOf("conversations.open")[0]?.params.users, "U0042");
    const posted = slack.callsOf("chat.postMessage")[0]!;
    assert.equal(posted.params.channel, "D0042");
    assert.match(String(posted.params.text), /Athena · Wang/);
    assert.match(String(posted.params.text), /ABCDEFGHJK/);
    assert.equal(
      await slackDriver().greet!({
        bot: botRecord(),
        secrets: SECRETS,
        apiBase: slack.apiBase,
        code: "ABCDEFGHJK",
        language: "en",
      }),
      false,
    );
  });

  it("greets its person in the language Athena is in", () => {
    assert.match(greeting("Athena", "ABCDEFGHJK", "en"), /^Hi, I'm Athena/);
    const chinese = greeting("小雅", "ABCDEFGHJK", "zh_CN");
    assert.match(chinese, /^你好，我是 小雅/);
    assert.match(chinese, /ABCDEFGHJK/);
  });
});
