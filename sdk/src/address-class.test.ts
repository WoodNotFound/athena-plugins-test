import assert from "node:assert/strict";
import test from "node:test";
import { addressClass } from "./address-class";

test("an address inside another notation is as private as it is itself", () => {
  for (const address of [
    "127.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::7f00:1",
    // Translated, by a network's own gateway or a tunnel.
    "::ffff:0:127.0.0.1",
    "::ffff:0:7f00:1",
    "64:ff9b::7f00:1",
    "64:ff9b:1::7f00:1",
    "2002:7f00:1::",
    "2001:0:7f00:1::",
  ])
    assert.equal(addressClass(address), "private", address);
  for (const address of [
    "93.184.215.14",
    "::ffff:93.184.215.14",
    "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
    "2001:4860:4860::8888",
  ])
    assert.equal(addressClass(address), "public", address);
});
