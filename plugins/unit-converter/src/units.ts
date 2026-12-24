export type Quantity =
  | "length"
  | "weight"
  | "temperature"
  | "area"
  | "volume"
  | "speed"
  | "data size";

/** `times` leads to the quantity's own unit; `plus`, added first, is for temperatures. */
export interface Unit {
  quantity: Quantity;
  times: number;
  plus?: number;
}

const of = (quantity: Quantity, units: Record<string, number>): Record<string, Unit> =>
  Object.fromEntries(Object.entries(units).map(([name, times]) => [name, { quantity, times }]));

/** Every unit, by the name the model uses. The factors are the units' definitions. */
export const UNITS: Readonly<Record<string, Unit>> = {
  // Meters.
  ...of("length", {
    micrometer: 1e-6,
    millimeter: 1e-3,
    centimeter: 1e-2,
    meter: 1,
    kilometer: 1000,
    inch: 0.0254,
    foot: 0.3048,
    yard: 0.9144,
    mile: 1609.344,
    nautical_mile: 1852,
    chi: 1 / 3,
    li: 500,
  }),
  // Kilograms.
  ...of("weight", {
    microgram: 1e-9,
    milligram: 1e-6,
    gram: 1e-3,
    kilogram: 1,
    metric_ton: 1000,
    ounce: 0.45359237 / 16,
    pound: 0.45359237,
    stone: 0.45359237 * 14,
    us_ton: 0.45359237 * 2000,
    imperial_ton: 0.45359237 * 2240,
    liang: 0.05,
    jin: 0.5,
  }),
  // Kelvins.
  celsius: { quantity: "temperature", times: 1, plus: 273.15 },
  fahrenheit: { quantity: "temperature", times: 5 / 9, plus: 459.67 },
  kelvin: { quantity: "temperature", times: 1 },
  // Square meters.
  ...of("area", {
    square_millimeter: 1e-6,
    square_centimeter: 1e-4,
    square_meter: 1,
    square_kilometer: 1e6,
    hectare: 1e4,
    square_inch: 0.0254 ** 2,
    square_foot: 0.3048 ** 2,
    square_yard: 0.9144 ** 2,
    square_mile: 1609.344 ** 2,
    acre: 0.9144 ** 2 * 4840,
    mu: 2000 / 3,
  }),
  // Liters.
  ...of("volume", {
    milliliter: 1e-3,
    liter: 1,
    cubic_centimeter: 1e-3,
    cubic_meter: 1000,
    cubic_inch: 0.016387064,
    cubic_foot: 28.316846592,
    us_teaspoon: 3.785411784 / 768,
    us_tablespoon: 3.785411784 / 256,
    us_fluid_ounce: 3.785411784 / 128,
    us_cup: 3.785411784 / 16,
    us_pint: 3.785411784 / 8,
    us_quart: 3.785411784 / 4,
    us_gallon: 3.785411784,
    imperial_fluid_ounce: 4.54609 / 160,
    imperial_pint: 4.54609 / 8,
    imperial_gallon: 4.54609,
  }),
  // Meters per second.
  ...of("speed", {
    meter_per_second: 1,
    kilometer_per_hour: 1 / 3.6,
    foot_per_second: 0.3048,
    mile_per_hour: 0.44704,
    knot: 1852 / 3600,
  }),
  // Bytes.
  ...of("data size", {
    bit: 1 / 8,
    kilobit: 1e3 / 8,
    megabit: 1e6 / 8,
    gigabit: 1e9 / 8,
    byte: 1,
    kilobyte: 1e3,
    megabyte: 1e6,
    gigabyte: 1e9,
    terabyte: 1e12,
    petabyte: 1e15,
    kibibyte: 2 ** 10,
    mebibyte: 2 ** 20,
    gibibyte: 2 ** 30,
    tebibyte: 2 ** 40,
    pebibyte: 2 ** 50,
  }),
};
