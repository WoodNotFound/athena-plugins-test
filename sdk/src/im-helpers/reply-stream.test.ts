import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ReplyStream } from "./reply-stream";

function fakeTarget(options: { failSend?: boolean } = {}) {
  const messages: string[] = [];
  const calls: string[] = [];
  return {
    messages,
    calls,
    target: {
      async send(text: string) {
        calls.push(`send:${text}`);
        if (options.failSend) throw new Error("refused");
        messages.push(text);
        return messages.length - 1;
      },
      async edit(ref: number, text: string) {
        calls.push(`edit:${ref}:${text}`);
        messages[ref] = text;
      },
    },
  };
}

/** A manual clock: timers run when `flush` is called. */
function manualTimers() {
  const pending: Array<() => void> = [];
  return {
    setTimer: (fn: () => void) => {
      pending.push(fn);
      return pending.length;
    },
    clearTimer: () => {
      pending.length = 0;
    },
    async flush() {
      while (pending.length) pending.shift()!();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe("ReplyStream", () => {
  it("cuts a growing reply between Markdown blocks, reopening a code block", async () => {
    const { target, messages } = fakeTarget();
    const timers = manualTimers();
    const stream = new ReplyStream(target, { ...timers, limit: 40 });
    stream.append("Intro **text**\n\n```sh\n");
    await timers.flush();
    for (let i = 0; i < 6; i += 1) {
      stream.append(`echo ${i}\n`);
      await timers.flush();
    }
    await stream.finish();
    assert.ok(messages.length > 1, JSON.stringify(messages));
    assert.equal(messages[0], "Intro **text**");
    for (const message of messages.slice(1)) {
      assert.ok(message.length <= 40, message);
      assert.match(message, /^```sh\n[\s\S]*\n```$/);
    }
    const echoed = messages.join("\n").match(/echo \d/g);
    assert.deepEqual(echoed, ["echo 0", "echo 1", "echo 2", "echo 3", "echo 4", "echo 5"]);
  });

  it("measures each message as the platform counts it", async () => {
    const { target, messages } = fakeTarget();
    const timers = manualTimers();
    // Markup is free, as on Telegram: only the letters count.
    const measure = (text: string) => text.replace(/[*\s]/g, "").length;
    const stream = new ReplyStream(target, { ...timers, limit: 8, measure });
    await stream.finish("**aaaa**\n\n**bbbb**\n\n**cccc**");
    assert.deepEqual(messages, ["**aaaa**\n\n**bbbb**", "**cccc**"]);
  });

  it("shows the first text, edits with later text, and finishes with the final", async () => {
    const { target, messages, calls } = fakeTarget();
    const timers = manualTimers();
    const stream = new ReplyStream(target, timers);
    stream.append("Hel");
    await timers.flush();
    stream.append("lo");
    stream.append(" world");
    await timers.flush();
    await stream.finish("Hello world!");
    assert.deepEqual(messages, ["Hello world!"]);
    assert.deepEqual(calls, ["send:Hel", "edit:0:Hello world", "edit:0:Hello world!"]);
  });

  it("splits a long reply into several messages", async () => {
    const { target, messages } = fakeTarget();
    const timers = manualTimers();
    const stream = new ReplyStream(target, { ...timers, limit: 10 });
    await stream.finish("aaaaaaaaaa bbbbbbbbbb");
    assert.deepEqual(messages, ["aaaaaaaaaa", " bbbbbbbbb", "b"]);
  });

  it("keeps the streamed text when the final text is shorter", async () => {
    const { target, messages } = fakeTarget();
    const timers = manualTimers();
    const stream = new ReplyStream(target, timers);
    stream.append("a long streamed answer");
    await timers.flush();
    await stream.finish("short");
    assert.deepEqual(messages, ["a long streamed answer"]);
  });

  it("sends nothing for an empty reply and never rejects on a refused send", async () => {
    const empty = fakeTarget();
    await new ReplyStream(empty.target, manualTimers()).finish();
    assert.deepEqual(empty.calls, []);

    const refused = fakeTarget({ failSend: true });
    await new ReplyStream(refused.target, manualTimers()).finish("text");
    assert.deepEqual(refused.calls, ["send:text"]);
  });

  it("sends nothing more once cancelled: no waiting text, no final text", async () => {
    const { messages, calls, target } = fakeTarget();
    const timers = manualTimers();
    const stream = new ReplyStream(target, timers);
    stream.append("Hello");
    await timers.flush();
    stream.append(" world");
    stream.cancel();
    await timers.flush();
    await stream.finish("Hello world, and more");
    assert.deepEqual(messages, ["Hello"]);
    assert.deepEqual(calls, ["send:Hello"]);
  });
});
