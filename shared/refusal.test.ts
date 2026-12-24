import assert from "node:assert/strict";
import { test } from "node:test";
import { handedOn, refusalText } from "./refusal";

test("a body with nothing to hide stays byte for byte", () => {
  for (const body of [
    '{ "error": {"message": "max_tokens: 9000 is too many", "code": "x"} }',
    "Bad gateway",
    "",
  ])
    assert.equal(refusalText(body), body);
});

test("a shortened or whole key goes, and JSON stays JSON", () => {
  const body = JSON.stringify({
    error: {
      message: "Incorrect API key provided: sk-ab12****wxyz. See the site.",
      code: "invalid_api_key",
      details: [{ text: "Bearer abcdefgh12345678 was refused" }],
      status: 401,
    },
  });
  const clean = refusalText(body);
  assert.doesNotMatch(clean, /ab12|wxyz|abcdefgh/);
  const { error } = JSON.parse(clean);
  assert.equal(error.code, "invalid_api_key");
  assert.equal(error.status, 401);
  assert.match(error.message, /^Incorrect API \[REDACTED\] See the site\.$/);
  assert.doesNotMatch(refusalText("key=sk-ab12****wxyz"), /ab12|wxyz/);
});

test("words without an end take no time", () => {
  const start = performance.now();
  refusalText(`key${" ".repeat(1_000_000)}`);
  refusalText("a-".repeat(500_000));
  assert.ok(performance.now() - start < 500);
});

test("a success is handed on unread, a refusal with its status and headers", async () => {
  const success = new Response("sk-abcdefgh12345678");
  assert.equal(await handedOn(success), success);
  const refused = await handedOn(
    new Response("no: sk-abcdefgh12345678", {
      status: 429,
      headers: { "retry-after": "7", "content-length": "23" },
    }),
  );
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "7");
  assert.equal(refused.headers.get("content-length"), null);
  assert.equal(await refused.text(), "no: [REDACTED]");
});

test("a link to the vendor's help stays, a key in a link goes", () => {
  const help = "Add credits: https://vendor.test/d?to=%2F%5Bteam%5D%2Fbilling";
  assert.equal(refusalText(help), help);
  for (const link of [
    "https://vendor.test/v1?key=abc",
    "https://vendor.test/v1?x=1&access_token=%2Fabc",
    "https://vendor.test/v1?value=abc",
    "https://vendor.test/v1?to=%2Fab12cd34ef",
  ])
    assert.match(refusalText(link), /\[REDACTED\]$/, link);
});

test("a refusal whose body breaks off or never ends keeps its status", async () => {
  const sends = (pull: (at: number) => Uint8Array | undefined) => {
    let at = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = pull(at++);
        if (chunk) controller.enqueue(chunk);
        else controller.error(new Error("terminated"));
      },
    });
  };
  const headers = { "retry-after": "7" };
  const cut = await handedOn(
    new Response(
      sends((at) => (at ? undefined : Buffer.from("slow down"))),
      { status: 429, headers },
    ),
  );
  assert.deepEqual(
    [cut.status, cut.headers.get("retry-after"), await cut.text()],
    [429, "7", "slow down"],
  );
  let sent = 0;
  const endless = await handedOn(
    new Response(
      sends(() => {
        sent += 1024;
        return Buffer.alloc(1024, "a ");
      }),
      { status: 500 },
    ),
  );
  assert.equal((await endless.text()).length, 4096);
  assert.ok(sent < 1024 * 1024);
  assert.equal((await handedOn(new Response(null, { status: 304 }))).status, 304);
});

test("the number of a request stays, for the vendor's support", () => {
  const code = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
  for (const id of [`req_${code}`, `call_${code}`, `chatcmpl-${code}`])
    assert.equal(refusalText(`Give us ${id}.`), `Give us ${id}.`);
  for (const secret of [code, `other_${code}`, `sk-${code}`, `xreq_${code}`])
    assert.ok(!refusalText(`Give us ${secret}.`).includes(code), secret);
});
