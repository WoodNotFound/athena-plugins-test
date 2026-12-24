import assert from "node:assert/strict";
import { test } from "node:test";
import { imageSizeFromAssets, normalizeBox } from "./box";

test("box px is normalised by image size", () => {
  assert.deepEqual(
    normalizeBox({ left: 10, top: 20, right: 110, bottom: 70 }, "px", {
      width: 200,
      height: 100,
    }),
    { left: 0.05, top: 0.2, right: 0.55, bottom: 0.7 },
  );
});

test("box n1000 is normalised by 1000", () => {
  assert.deepEqual(normalizeBox({ left: 10, top: 20, right: 110, bottom: 70 }, "n1000"), {
    left: 0.01,
    top: 0.02,
    right: 0.11,
    bottom: 0.07,
  });
});

test("invalid boxes are rejected", () => {
  assert.equal(normalizeBox({ left: 10, top: 20, right: 10, bottom: 70 }, "n1000"), undefined);
  assert.equal(normalizeBox({ left: 10, top: 20, right: 110, bottom: 70 }, "px"), undefined);
});

test("imageSizeFromAssets checks PNG IHDR and reads JPEG dimensions with fill bytes", () => {
  const png = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2,
    0, 0, 0, 3,
  ]);
  assert.deepEqual(
    imageSizeFromAssets({
      image: { data_base64: Buffer.from(png).toString("base64") },
    }),
    { width: 2, height: 3 },
  );
  const badPng = new Uint8Array(png);
  badPng[13] = 0x42;
  assert.equal(
    imageSizeFromAssets({
      image: { data_base64: Buffer.from(badPng).toString("base64") },
    }),
    undefined,
  );
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe1, 0, 2, 0xff, 0xff, 0xff, 0xc0, 0, 9, 8, 0, 3, 0, 4, 1, 1,
  ]);
  assert.deepEqual(
    imageSizeFromAssets({
      image: { data_base64: Buffer.from(jpeg).toString("base64") },
    }),
    { width: 4, height: 3 },
  );
});
