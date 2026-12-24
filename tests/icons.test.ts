import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { svgProblems } from "../tools/icon.mts";

const tidyTool = fileURLToPath(new URL("../tools/tidy-svg.mjs", import.meta.url));

test("the icon check finds what it is for", () => {
  const svg = (body: string, size = 'width="24" height="24"') =>
    `<svg ${size} viewBox="0 0 24 24">${body}</svg>`;
  const good = '<path d="M1 2a5 5 0 0 1 -10 0zm0.5 -0.5"/><use href="#a"/>';
  assert.deepEqual(svgProblems(svg(good)), []);
  for (const local of [
    '<rect fill="url(#a)"/>',
    `<rect fill="url('#a')"/>`,
    `<rect fill='url( "#a" )'/>`,
    "<style>a{fill:url('#a')}</style>",
  ])
    assert.deepEqual(svgProblems(svg(local)), [], local);
  for (const bad of [
    svg("<script>alert(1)</script>"),
    svg('<rect onload="x()"/>'),
    svg('<image href="https://example.com/a.png"/>'),
    svg('<use xlink:href="other.svg#a"/>'),
    svg('<rect fill="url(https://example.com/a)"/>'),
    svg(`<rect fill="url('https://example.com/a')"/>`),
    svg('<style>@import "a.css";</style>'),
    svg('<rect style="fill:red"/>'),
    svg("", 'width="1em" height="1em"'),
    svg("", ""),
    svg('<path d="M1 2a5 5 0 01-4.45 3"/>'),
    svg("<path d='M1 2a5 5 0 01-4.45 3'/>"),
    svg('<path d = "M1 2a5 5 0 01-4.45 3"/>'),
    svg('<path d="M1 2a5 5 0 0 1-4.45 3"/>'),
    svg('<path d="M.5.5"/>'),
  ])
    assert.notDeepEqual(svgProblems(bad), [], bad);
});

test("the tidying tool reads either quoting and keeps no colour in a style", () => {
  const tidy = (svg: string) => {
    const folder = mkdtempSync(path.join(tmpdir(), "tidy-svg-"));
    try {
      const input = path.join(folder, "in.svg");
      const output = path.join(folder, "out.svg");
      writeFileSync(input, svg);
      execFileSync(process.execPath, [tidyTool, input, output], { stdio: "pipe" });
      return readFileSync(output, "utf8");
    } finally {
      rmSync(folder, { recursive: true });
    }
  };
  const tidied = tidy(
    "<svg height='1em' style='flex:none;line-height:1' viewBox='0 0 24 24' width = \"1em\"><path d = 'M1 2a5 5 0 01-4.45 3'/></svg>",
  );
  assert.deepEqual(svgProblems(tidied), [], tidied);
  for (const style of ["fill:red", "flex:none;stop-color:#fff"])
    assert.throws(
      () => tidy(`<svg viewBox="0 0 24 24"><path style="${style}"/></svg>`),
      /style/,
      style,
    );
});
