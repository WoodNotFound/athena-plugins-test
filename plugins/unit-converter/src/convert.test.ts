import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { unitConverterPlugin } from "./index";
import { UNITS } from "./units";

const { manifest } = unitConverterPlugin;

async function convert(value: number, from: string, to: string) {
  const { api, tools, account } = createTestApi({
    manifest,
    fetch: async () => assert.fail("a conversion asks nobody"),
  });
  await unitConverterPlugin.activate(api);
  return tools.get("convert")!(
    { value, from, to },
    { account, signal: new AbortController().signal, language: "en" },
  );
}

test("each quantity is converted by its exact definition", async () => {
  for (const [value, from, to, answer] of [
    [5, "mile", "kilometer", "8.04672"],
    [1, "nautical_mile", "meter", "1852"],
    [1, "pound", "gram", "453.59237"],
    [3, "jin", "kilogram", "1.5"],
    [1, "acre", "square_meter", "4046.8564224"],
    [3, "mu", "hectare", "0.2"],
    [1, "us_gallon", "liter", "3.785411784"],
    [1, "imperial_gallon", "liter", "4.54609"],
    [36, "kilometer_per_hour", "meter_per_second", "10"],
    [1, "gigabyte", "mebibyte", "953.674316406"],
    [100, "megabit", "megabyte", "12.5"],
    [98.6, "fahrenheit", "celsius", "37"],
    [0, "celsius", "kelvin", "273.15"],
    [-40, "celsius", "fahrenheit", "-40"],
    [32, "fahrenheit", "celsius", "0"],
    [-17.77777777777778, "celsius", "fahrenheit", "0"],
    [32.001, "fahrenheit", "celsius", "0.0005555556"],
  ] as const)
    assert.deepEqual(await convert(value, from, to), {
      text: `${value} ${from} = ${answer} ${to}`,
    });
});

test("a number too large to convert is refused", async () => {
  await assert.rejects(convert(1e308, "petabyte", "bit"), /too large/);
});

test("a result has no digits that only rounding made", async () => {
  assert.deepEqual(await convert(0.1, "meter", "centimeter"), {
    text: "0.1 meter = 10 centimeter",
  });
  assert.deepEqual(await convert(0.3, "kilogram", "gram"), {
    text: "0.3 kilogram = 300 gram",
  });
});

test("every unit converts into itself and back from the others of its quantity", async () => {
  for (const [from, { quantity }] of Object.entries(UNITS))
    for (const [to, other] of Object.entries(UNITS)) {
      if (other.quantity !== quantity) continue;
      const there = await convert(300, from, to);
      assert.ok("text" in there);
      const middle = Number(/ = (\S+) /.exec(there.text)![1]);
      const back = await convert(middle, to, from);
      assert.ok("text" in back);
      const result = Number(/ = (\S+) /.exec(back.text)![1]);
      assert.ok(Math.abs(result - 300) < 1e-6, `${from} ${to} ${result}`);
    }
});

test("units of two quantities are refused in words the model can use", async () => {
  await assert.rejects(convert(1, "mile", "kilogram"), {
    message:
      "mile measures length and kilogram measures weight: one cannot be converted into the other.",
  });
});

test("a temperature below absolute zero is refused", async () => {
  await assert.rejects(convert(-300, "celsius", "kelvin"), /absolute zero/);
  assert.deepEqual(await convert(-273.15, "celsius", "kelvin"), {
    text: "-273.15 celsius = 0 kelvin",
  });
});

test("the manifest offers exactly the units the code knows", () => {
  const [tool] = manifest.contributes.tools!;
  const { from, to } = tool!.inputSchema.properties as Record<string, { enum: string[] }>;
  assert.deepEqual(from!.enum, Object.keys(UNITS));
  assert.deepEqual(to!.enum, Object.keys(UNITS));
  assert.equal(tool!.effect, "local");
});
