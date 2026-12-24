import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, compatibleApi, isMajorChange, isVersion } from "./version";

test("versions are in semver's order", () => {
  const ordered = [
    "0.9.10",
    "1.0.0-1",
    "1.0.0-2",
    "1.0.0-10",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0",
    "1.0.2",
    "1.0.10",
    "1.2.0",
    "2.0.0",
    "10.0.0",
  ];
  for (const [i, a] of ordered.entries())
    for (const [j, b] of ordered.entries())
      assert.equal(Math.sign(compareVersions(a, b)), Math.sign(i - j), `${a} ${b}`);
  assert.equal(compareVersions("1.0.0+a", "1.0.0+b"), 0);
  assert.throws(() => compareVersions("1.0", "1.0.0"));
});

test("only strict versions are versions", () => {
  for (const good of ["0.0.1", "1.2.3-rc.1", "1.2.3+build"])
    assert.equal(isVersion(good), true, good);
  for (const bad of ["1", "1.0", "v1.0.0", "01.0.0", "1.0.0 ", "", 1, null])
    assert.equal(isVersion(bad), false, String(bad));
});

test("a change of the first number is a major one", () => {
  assert.equal(isMajorChange("1.9.9", "2.0.0"), true);
  assert.equal(isMajorChange("1.0.0", "1.9.0"), false);
  assert.equal(isMajorChange("2.0.0", "10.0.0"), true);
});

test("a plugin says which interface versions it runs with", () => {
  for (const [range, accepted] of [
    ["^1.0.0", true],
    ["^1.1.0", false],
    ["^2.0.0", false],
    [">=1.0.0 <2.0.0", true],
    ["1.x || 2.x", true],
    ["not a range", false],
  ] as const)
    assert.equal(compatibleApi(range, "1.0.0"), accepted, range);
  assert.equal(compatibleApi("^1.0.0", "1.4.0"), true);
});
