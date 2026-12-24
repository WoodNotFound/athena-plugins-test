import assert from "node:assert/strict";
import { test } from "node:test";
import { PLACEHOLDER_KEY, socketRequest } from "./socket-request";

const KEY = "the-real-key-1234";
const origin = "https://api.vendor.test";
const secret = {
  key: "apiKey",
  in: "header",
  name: "authorization",
  prefix: "Bearer ",
} as const;

test("the key takes the place a vendor's package left for it", () => {
  const made = socketRequest(
    {
      url: `wss://api.vendor.test/v1?key=${PLACEHOLDER_KEY}&model=a`,
      protocols: ["realtime", `api-key.${PLACEHOLDER_KEY}`],
      headers: {
        "x-key": PLACEHOLDER_KEY,
        host: "other.test",
        gone: undefined,
      },
    },
    { origin, secret, key: KEY },
  );
  assert.equal(made.url.href, `wss://api.vendor.test/v1?key=${KEY}&model=a`);
  assert.deepEqual(made.protocols, ["realtime", `api-key.${KEY}`]);
  assert.deepEqual(made.headers, {
    authorization: `Bearer ${KEY}`,
    "x-key": KEY,
  });
  assert.equal(
    socketRequest(
      { url: "https://api.vendor.test/v1" },
      { origin, secret: { key: "apiKey", in: "query", name: "k" }, key: KEY },
    ).url.href,
    `wss://api.vendor.test/v1?k=${KEY}`,
  );
});

test("a socket goes to the origin that was checked and no other", () => {
  for (const url of [
    "wss://other.test/v1",
    "ws://api.vendor.test/v1",
    "wss://api.vendor.test:8443/v1",
    "wss://api.vendor.test.other.test/",
  ])
    assert.throws(
      () => socketRequest({ url }, { origin, secret, key: KEY }),
      /instance_origin_mismatch/,
      url,
    );
  assert.throws(
    () => socketRequest({ url: "wss://a:b@api.vendor.test/" }, { origin }),
    /url_credentials_forbidden/,
  );
});

test("without a key nothing that stands for one is sent", () => {
  const made = socketRequest(
    {
      url: `wss://api.vendor.test/v1?key=${PLACEHOLDER_KEY}`,
      protocols: [`api-key.${PLACEHOLDER_KEY}`, "realtime"],
      headers: { authorization: `Bearer ${PLACEHOLDER_KEY}` },
    },
    { origin, secret },
  );
  assert.equal(made.url.href, "wss://api.vendor.test/v1");
  assert.deepEqual(made.protocols, ["realtime"]);
  assert.deepEqual(made.headers, {});
});

test("an unusable key is not repeated in the error", () => {
  assert.throws(
    () => socketRequest({ url: "wss://api.vendor.test/" }, { origin, secret, key: "bad\nkey" }),
    (error: Error) => error.message === "invalid_secret",
  );
});
