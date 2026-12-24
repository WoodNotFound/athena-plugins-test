import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const MAX_ICON_BYTES = 64 * 1024;

/** What is wrong with a plugin's icon.svg or icon.png. */
export function iconProblems(folder: string): string[] {
  const icon = ["icon.svg", "icon.png"].find((name) => existsSync(path.join(folder, name)));
  if (!icon) return ["icon.svg or icon.png is missing"];
  const file = path.join(folder, icon);
  if (statSync(file).size >= MAX_ICON_BYTES) return [`${icon} is over 64 KB`];
  return icon === "icon.svg"
    ? svgProblems(readFileSync(file, "utf8")).map((problem) => `icon.svg has ${problem}`)
    : [];
}

/** What keeps an SVG from being safe, self-contained and drawn by macOS. */
export function svgProblems(svg: string): string[] {
  const problems: string[] = [];
  const found = (pattern: RegExp, problem: string) => {
    if (pattern.test(svg)) problems.push(problem);
  };
  found(/<script[\s/>]/i, "a script");
  found(/\son[a-z]+\s*=/i, "an on* attribute");
  found(/\sstyle\s*=/i, "a style attribute");
  found(/\shref\s*=\s*["'](?!#)|:href\s*=\s*["'](?!#)/i, "an outside href");
  found(/url\((?!\s*["']?\s*#)/i, "an outside url()");
  found(/@import|<!DOCTYPE|<!ENTITY/i, "an outside reference");
  found(/\d(em|ex)\b["';]/i, "a size in em");
  const open = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  for (const side of ["width", "height"])
    if (!new RegExp(`\\s${side}\\s*=\\s*(["'])\\d+(\\.\\d+)?\\1`).test(open))
      problems.push(`no numeric ${side}`);

  // macOS does not read numbers run together, above all an arc's two flags.
  for (const [, , data] of svg.matchAll(/\sd\s*=\s*(["'])([\s\S]*?)\1/g)) {
    for (const [, command, rest] of data!.matchAll(
      /([MmZzLlHhVvCcSsQqTtAa])([^MmZzLlHhVvCcSsQqTtAa]*)/g,
    )) {
      const values = rest!.split(/[\s,]+/).filter(Boolean);
      const joined = values.find((value) => !/^-?(\d+(\.\d+)?|\.\d+)(e-?\d+)?$/.test(value));
      if (joined !== undefined) problems.push(`path numbers run together: ${joined}`);
      else if (
        /a/i.test(command!) &&
        (values.length % 7 !== 0 ||
          values.some((value, i) => (i % 7 === 3 || i % 7 === 4) && !/^[01]$/.test(value)))
      )
        problems.push(`arc flags run together: ${rest!.trim()}`);
    }
  }
  return problems;
}
