/**
 * The Slack agent stream against a stand-in API whose calls this test
 * settles, so what happens between a call and its answer is exact.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SlackAgentStream, type FallbackReply } from "./agent-stream";
import { SlackApiError, type SlackApi } from "./slack-api";

function harness(options: { refuseStart?: boolean } = {}) {
  const calls: string[] = [];
  let answerStart!: () => void;
  const started = new Promise<void>((resolve) => {
    answerStart = resolve;
  });
  const api = {
    async startStream(params: { markdownText: string }) {
      calls.push(`start:${params.markdownText}`);
      await started;
      if (options.refuseStart) {
        throw new SlackApiError("slack-not_allowed", "chat.startStream", "not_allowed");
      }
      return { ts: "1.1" };
    },
    async appendStream(params: { markdownText: string }) {
      calls.push(`append:${params.markdownText}`);
      return {};
    },
    async stopStream(params: { markdownText?: string }) {
      calls.push(`stop:${params.markdownText ?? ""}`);
      return {};
    },
  } as unknown as SlackApi;
  const fallbacks: string[] = [];
  let paired = true;
  const stream = new SlackAgentStream({
    api,
    channel: "D1",
    threadTs: "1.0",
    signal: new AbortController().signal,
    proceed: () => paired,
    fallback: (): FallbackReply => ({
      append: (delta) => fallbacks.push(`append:${delta}`),
      finish: async (text) => {
        fallbacks.push(`finish:${text ?? ""}`);
      },
      cancel: () => fallbacks.push("cancel"),
    }),
    intervalMs: 5,
  });
  return {
    stream,
    calls,
    fallbacks,
    answerStart,
    unpair: () => {
      paired = false;
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

describe("SlackAgentStream", () => {
  it("opens no fallback reply when Slack refuses the stream after the chat was unpaired", async () => {
    const h = harness({ refuseStart: true });
    h.stream.append("Hello");
    await tick();
    assert.deepEqual(h.calls, ["start:Hello"]);
    h.unpair();
    h.answerStart();
    await tick();
    await h.stream.finish("Hello world");
    assert.deepEqual(h.fallbacks, []);
  });

  it("closes a stream that started after the chat was unpaired, showing nothing more", async () => {
    const h = harness();
    h.stream.append("Hello");
    await tick();
    h.stream.append(" world");
    h.unpair();
    h.answerStart();
    await tick();
    await h.stream.finish("Hello world, and more");
    await tick();
    assert.equal(
      h.calls.some((call) => call.startsWith("append:")),
      false,
    );
    assert.equal(h.calls.filter((call) => call.startsWith("stop:")).length <= 1, true);
    assert.equal(
      h.calls.some((call) => call.includes("world")),
      false,
    );
  });

  it("never streams a mention: `<` outside code goes out as `&lt;`, across pieces", async () => {
    const h = harness();
    h.answerStart();
    h.stream.append("Hi <!channel> `a");
    await tick();
    h.stream.append(" <b>` and <@U1>\n\n```\n<x>\n```\n");
    await tick();
    await h.stream.finish();
    assert.deepEqual(h.calls.slice(0, 2), [
      "start:Hi &lt;!channel> `a",
      "append: <b>` and &lt;@U1>\n\n```\n<x>\n```\n",
    ]);
  });
});
