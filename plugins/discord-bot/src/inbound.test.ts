import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DiscordApi } from "./discord-api";
import { readDiscordInteraction, readDiscordMessage } from "./inbound";
import { TOKEN } from "./test-support";

const BOT = "100000000000000001";
const OWNER = "200000000000000001";

describe("readDiscordMessage", () => {
  const api = new DiscordApi({ token: TOKEN });

  it("is not direct from another bot, and drops system messages", () => {
    const fromBot = readDiscordMessage(
      {
        id: "1",
        channel_id: "9",
        type: 0,
        author: { id: "5", username: "other", bot: true },
      },
      api,
      BOT,
    );
    assert.equal(fromBot?.kind === "message" && fromBot.direct, false);
    assert.equal(
      readDiscordMessage(
        {
          id: "2",
          channel_id: "9",
          type: 7,
          author: { id: OWNER, username: "o" },
        },
        api,
        BOT,
      ),
      undefined,
    );
  });

  it("does not call an audio file a voice note without the voice-message flag", () => {
    const event = readDiscordMessage(
      {
        id: "3",
        channel_id: "9",
        author: { id: OWNER, username: "o" },
        attachments: [
          {
            id: "4",
            filename: "song.ogg",
            content_type: "audio/ogg",
            url: "https://cdn.discordapp.com/a",
          },
        ],
      },
      api,
      BOT,
    );
    assert.ok(event?.kind === "message");
    assert.equal(event.files[0]!.voice, undefined);
  });

  it("never fetches an attachment from a host that is not Discord's CDN", async () => {
    const event = readDiscordMessage(
      {
        id: "5",
        channel_id: "9",
        author: { id: OWNER, username: "o" },
        attachments: [{ id: "6", filename: "x", url: "http://169.254.169.254/latest" }],
      },
      api,
      BOT,
    );
    assert.ok(event?.kind === "message");
    assert.equal(event.files[0]!.mediaType, "application/octet-stream");
    await assert.rejects(event.files[0]!.download(), /discord-attachment-url/);
  });
});

describe("readDiscordInteraction", () => {
  it("reads only message-component presses that name a message", () => {
    const ack = async () => undefined;
    assert.equal(
      readDiscordInteraction(
        {
          id: "1",
          application_id: "2",
          type: 2,
          token: "t",
          channel_id: "9",
          user: { id: OWNER, username: "o" },
        },
        ack,
      ),
      undefined,
    );
    assert.equal(
      readDiscordInteraction(
        {
          id: "1",
          application_id: "2",
          type: 3,
          token: "t",
          channel_id: "9",
          user: { id: OWNER, username: "o" },
        },
        ack,
      ),
      undefined,
    );
  });
});
