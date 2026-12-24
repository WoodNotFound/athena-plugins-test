import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { isErrorNamed } from "@phi-ai/athena-plugin-sdk/errors";
import { downloadFile, request, waitedOut, type NoAnswer } from "./http";

async function platform(t: TestContext, answer: RequestListener) {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

class PlatformError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const failed = (reason: NoAnswer) => new PlatformError(reason);
const call = { fetch, failed, timeoutMs: 5_000 };

test("a platform that does not answer in time is told from one out of reach", async (t) => {
  const silent = await platform(t, () => {});
  await assert.rejects(request(silent, {}, { ...call, timeoutMs: 20 }), {
    code: "timeout",
  });
  await assert.rejects(request("http://127.0.0.1:1/", {}, call), {
    code: "transport",
  });
});

test("a request its caller gave up is no failure of the platform", async (t) => {
  const silent = await platform(t, () => {});
  const stop = new AbortController();
  const asked = request(silent, {}, { ...call, signal: stop.signal });
  stop.abort(new Error("the bot stopped"));
  await assert.rejects(asked, { message: "the bot stopped" });
});

test("a file is read whole up to the limit", async (t) => {
  const url = await platform(t, (_request, response) => response.end("0123456789"));
  const response = await request(url, {}, call);
  const bytes = await downloadFile(response, { ...call, limit: 10 });
  assert.equal(new TextDecoder().decode(bytes), "0123456789");
});

test("a file over the limit is left, whatever the platform said of its size", async (t) => {
  let sent = 0;
  let closed = false;
  const url = await platform(t, (_request, response) => {
    response.on("close", () => (closed = true));
    const more = () => {
      if (closed) return;
      sent += 64 * 1024;
      response.write(Buffer.alloc(64 * 1024), () => setImmediate(more));
    };
    more();
  });
  const response = await request(url, {}, call);
  await assert.rejects(downloadFile(response, { ...call, limit: 100_000 }), (error) =>
    isErrorNamed(error, "FileTooLargeError"),
  );
  for (let tries = 0; !closed && tries < 100; tries += 1)
    await new Promise((done) => setTimeout(done, 10));
  assert.ok(closed, "the rest is not downloaded");
  assert.ok(sent < 50 * 1024 * 1024);

  const said = await platform(t, (_request, answer) => {
    answer.writeHead(200, { "content-length": "100001" });
    answer.write("the first of many");
  });
  await assert.rejects(
    downloadFile(await request(said, {}, call), { ...call, limit: 100_000 }),
    (error) => isErrorNamed(error, "FileTooLargeError"),
  );
});

test("a file cut off half way is a failure of the platform", async (t) => {
  const url = await platform(t, (_request, response) => {
    response.writeHead(200, { "content-length": "100" });
    response.write("half");
    setTimeout(() => response.destroy(), 20);
  });
  await assert.rejects(downloadFile(await request(url, {}, call), { ...call, limit: 1_000 }), {
    code: "transport",
  });
});

test("a rate limit is waited out when it is short, and the bot still runs", async () => {
  const stop = new AbortController();
  assert.equal(await waitedOut(undefined, stop.signal), false);
  assert.equal(await waitedOut(31, stop.signal), false);
  assert.equal(await waitedOut(0.01, stop.signal), true);
  assert.equal(await waitedOut(0.01), true);
  const waiting = waitedOut(30, stop.signal);
  stop.abort();
  assert.equal(await waiting, false);
});
