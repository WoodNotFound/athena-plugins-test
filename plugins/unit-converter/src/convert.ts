import { UNITS, type Unit } from "./units";

/** Fewer than a number holds, so that rounding along the way does not show. */
const DIGITS = 12;
/** Where zero is moved, what rounding made is as large at every temperature. */
const DECIMALS = 10;

export function convert(value: number, from: string, to: string): string {
  const source = unit(from);
  const target = unit(to);
  if (source.quantity !== target.quantity)
    throw new Error(
      `${from} measures ${source.quantity} and ${to} measures ${target.quantity}: one cannot be converted into the other.`,
    );
  const base = (value + (source.plus ?? 0)) * source.times;
  if (source.quantity === "temperature" && base < 0)
    throw new Error(`${value} ${from} is below absolute zero.`);
  const result = base / target.times - (target.plus ?? 0);
  if (!Number.isFinite(result))
    throw new Error(`${value} ${from} is too large a number to convert.`);
  const shown = target.plus === undefined ? result : Number(result.toFixed(DECIMALS));
  return `${value} ${from} = ${Number(shown.toPrecision(DIGITS))} ${to}`;
}

function unit(name: string): Unit {
  const found = Object.hasOwn(UNITS, name) ? UNITS[name] : undefined;
  if (!found) throw new Error(`There is no unit ${name}.`);
  return found;
}
