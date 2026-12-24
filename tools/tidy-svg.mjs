// Rewrites a vendor's SVG icon into the form README.md asks for:
//   node tidy-svg.mjs <in.svg> <out.svg>
// macOS cannot read path numbers that run together, arc flags above all.
import { readFileSync, writeFileSync } from "node:fs";

const number = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const separator = /[\s,]*/y;

function tidyPath(data) {
  let at = 0;
  const read = (pattern) => {
    pattern.lastIndex = at;
    const match = pattern.exec(data);
    if (match) at = pattern.lastIndex;
    return match?.[0];
  };
  let out = "";
  let arc = false;
  let index = 0;
  read(separator);
  while (at < data.length) {
    const command = read(/[MmZzLlHhVvCcSsQqTtAa]/y);
    if (command) {
      out += command;
      arc = command === "a" || command === "A";
      index = 0;
    } else {
      // An arc's fourth and fifth of seven numbers are one-character flags.
      const flag = arc && (index % 7 === 3 || index % 7 === 4);
      const value = read(flag ? /[01]/y : number);
      if (value === undefined)
        throw new Error(`cannot read the path at "${data.slice(at, at + 20)}"`);
      out += `${index ? " " : ""}${value.replace(/^\+/, "").replace(/\.(?!\d)/, "")}`;
      index += 1;
    }
    read(separator);
  }
  return out;
}

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("usage: tidy-svg.mjs <in.svg> <out.svg>");
const svg = readFileSync(input, "utf8");
const viewBox = /\sviewBox\s*=\s*(["'])\s*[^\s"']+\s+[^\s"']+\s+([^\s"']+)\s+([^\s"']+)\s*\1/.exec(
  svg,
);
if (!viewBox) throw new Error("the icon has no viewBox");
const [, , width, height] = viewBox;

// A style is dropped only when it says nothing about how the icon is drawn:
// anything else, a colour above all, has to be moved to attributes by hand.
const style = /\sstyle\s*=\s*(["'])([\s\S]*?)\1/g;
for (const [, , value] of svg.matchAll(style))
  for (const declaration of value.split(";")) {
    const property = declaration.split(":")[0].trim();
    if (property && property !== "flex" && property !== "line-height")
      throw new Error(`the style "${value}" holds more than layout`);
  }
const tidied = svg
  .replace(style, "")
  .replace(/<svg\b[^>]*>/, (open) =>
    open
      .replace(/\s(?:width|height)\s*=\s*(["'])[^"']*\1/g, "")
      .replace(/^<svg/, `<svg width="${width}" height="${height}"`),
  )
  .replace(
    /(\sd)\s*=\s*(["'])([\s\S]*?)\2/g,
    (_, name, quote, data) => `${name}="${tidyPath(data)}"`,
  );
writeFileSync(output, `${tidied.trim()}\n`);
