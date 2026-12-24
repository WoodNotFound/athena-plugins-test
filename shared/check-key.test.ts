import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { checkKey } from "./check-key";

const answer = (status: number, body: unknown = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
  });
const outcome = (send: () => Promise<Response>, options?: Parameters<typeof checkKey>[1]) =>
  checkKey(send, options).then(
    () => "accepted",
    (error: PluginSettingsError) => {
      assert.ok(error instanceof PluginSettingsError, String(error));
      return error.code;
    },
  );

test("a status says whether the key was accepted", async () => {
  for (const [status, code] of [
    [200, "accepted"],
    [204, "accepted"],
    // The key is good; it has only been used a lot.
    [429, "accepted"],
    [401, "key_rejected"],
    [403, "key_rejected"],
    [500, "vendor_unavailable"],
    [503, "vendor_unavailable"],
    [400, "vendor_refused"],
    [402, "vendor_refused"],
    [404, "vendor_refused"],
  ] as const)
    assert.equal(
      await outcome(async () => (status === 204 ? new Response(null, { status }) : answer(status))),
      code,
      String(status),
    );
});

test("a vendor's own rules come before the status", async () => {
  const send = async () => answer(400, "Authentication Fails");
  const accepts = (status: number) => status === 400;
  assert.equal(await outcome(send, { accepts }), "accepted");
  const rejects = (_: number, body: string) => body.includes("Authentication");
  assert.equal(await outcome(send, { rejects }), "key_rejected");
  assert.equal(await outcome(send, { accepts, rejects }), "key_rejected");
  assert.equal(
    await outcome(async () => answer(200, "no"), { rejects: () => true }),
    "key_rejected",
  );
});

test("a request that got no answer says where it ended", async () => {
  const failing = (error: unknown) => async () => {
    throw error;
  };
  const connection = (code: string) =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(code), { code }),
    });
  for (const [error, code] of [
    [new Error("address_unavailable"), "address_unreachable"],
    [connection("ECONNREFUSED"), "address_unreachable"],
    [connection("UND_ERR_CONNECT_TIMEOUT"), "address_unreachable"],
    [connection("UND_ERR_HEADERS_TIMEOUT"), "vendor_unavailable"],
    [new DOMException("late", "TimeoutError"), "vendor_unavailable"],
    [new DOMException("stopped", "AbortError"), "vendor_unavailable"],
    [new Error("redirect_forbidden:https://x.example"), "vendor_refused"],
    // The host could not even put it into a header.
    [new Error("invalid_secret"), "key_rejected"],
  ] as const)
    assert.equal(await outcome(failing(error)), code, String(error));
  // What the host refuses is not the vendor's word.
  await assert.rejects(
    checkKey(failing(new Error("secret_origin_mismatch"))),
    /^Error: secret_origin_mismatch$/,
  );
});

test("the vendor's message goes along with the error", async () => {
  const detail = (body: unknown, status = 401) =>
    checkKey(async () => answer(status, body)).then(
      () => assert.fail("accepted"),
      (error: PluginSettingsError) => error.detail,
    );
  assert.equal(await detail({ error: { message: "No such key" } }), "No such key");
  assert.equal(await detail({ error: { message: "Down" } }, 500), "Down");
  // TypeSafe's form.
  assert.equal(await detail({ detail: { message: "Not valid" } }), "Not valid");
  for (const key of ["error", "detail", "message"])
    assert.equal(await detail({ [key]: "Not valid" }), "Not valid", key);
  for (const body of ["<html>", "", "null", [], { error: { message: 1 } }, {}])
    assert.equal(await detail(body), undefined);
});
