import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { PLUGIN_CODE, readCode, root } from "../test-support/code";

// What the code of a plugin may import and reach, and what no file here names.

/** Every module a file names in an import or export, of types too. */
function importsOf(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      found.push(node.moduleReference.expression.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The plugin or template a file is in, or `shared` or `sdk/src`. */
const folderOf = (file: string): string | undefined =>
  /^(?:(?:plugins|templates)\/[^/]+|community\/[^/]+\/[^/]+|shared|sdk\/src)(?=\/)/.exec(file)?.[0];

/**
 * The folders of the IM bots, by their manifests: a community plugin has any
 * name. A bot brings nothing else, and keeps the connection to its platform
 * itself: it is given its token, and opens sockets and sends requests with it.
 */
const imBots = (): string[] =>
  globSync("{plugins/*,community/*/*,templates/*}/athena-plugin.json", { cwd: root })
    .filter((file) =>
      Boolean(JSON.parse(readFileSync(path.join(root, file), "utf8")).contributes?.imChannels),
    )
    .map((file) => path.dirname(file).split(path.sep).join("/"));

/** Whether a file may import this. */
function mayImport(
  file: string,
  specifier: string,
  { isTest, isBot }: { isTest: boolean; isBot: boolean },
): boolean {
  const folder = folderOf(file);
  const target = path.posix.join(path.posix.dirname(file), specifier);
  if (folder === "sdk/src") {
    // The SDK stands alone: a plugin built with it brings nothing else along,
    // but for the Markdown parser every IM bot needs, which only a plugin that
    // imports `im-helpers` carries.
    return specifier.startsWith(".")
      ? target.startsWith("sdk/src/")
      : specifier.startsWith("node:") ||
          (specifier === "marked" && file.startsWith("sdk/src/im-helpers/")) ||
          (isTest && specifier.startsWith("@phi-ai/athena-plugin-sdk/"));
  }
  if (!specifier.startsWith(".")) {
    return (
      specifier.startsWith("@phi-ai/athena-plugin-sdk/") ||
      specifier.startsWith("@ai-sdk/") ||
      specifier === "node:util" ||
      (specifier === "ws" && isBot) ||
      (isTest && specifier.startsWith("node:"))
    );
  }
  // A test may import what a plugin may not, so nothing shipped goes by one.
  if (!isTest && /(?:\.test|\/src\/test-support)(?:\.[jt]s)?$/.test(target)) return false;
  if (isTest && target.startsWith("test-support/")) return true;
  return target.startsWith(`${folder}/`) || target.startsWith("shared/");
}

/**
 * Whether a node is only a type, and nothing of it runs. What a class extends
 * runs, and so does `name<Type>`, though the parser has one kind of node for these
 * and for what a class implements and an interface extends.
 */
function isOnlyType(node: ts.Node): boolean {
  if (!ts.isExpressionWithTypeArguments(node)) return ts.isTypeNode(node);
  const { parent } = node;
  return (
    ts.isHeritageClause(parent) &&
    (parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(parent.parent))
  );
}

const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"];
const GLOBAL_OBJECTS = ["globalThis", "global", "window", "self"];

/**
 * What the given files (path from the root -> text) import or reach that they
 * may not, as `<file> -> <what>`. A plugin sends every request through
 * `api.fetch`, where Athena adds the key and checks the address, so a global that
 * opens a connection is refused. A local or a parameter named `fetch` is not that
 * global, nor is `typeof fetch`: the checker says which name is which, and needs
 * no library or import for it.
 */
function violations(files: ReadonlyMap<string, string>, bots: readonly string[]): string[] {
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noResolve: true,
    target: ts.ScriptTarget.Latest,
    types: [],
  };
  const program = ts.createProgram([...files.keys()], options, {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => "",
    fileExists: (file) => files.has(file),
    readFile: (file) => files.get(file),
    getSourceFile: (file, target) =>
      files.has(file) ? ts.createSourceFile(file, files.get(file)!, target, true) : undefined,
  });
  const checker = program.getTypeChecker();
  const isGlobal = (node: ts.Identifier): boolean => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return !symbol?.declarations?.length;
  };
  const found: string[] = [];
  for (const file of files.keys()) {
    const source = program.getSourceFile(file)!;
    const folder = folderOf(file);
    const isBot = folder !== undefined && bots.includes(folder);
    // A bot has a stand-in of its platform in `src/test-support.ts`.
    const isTest = file.endsWith(".test.ts") || (isBot && file === `${folder}/src/test-support.ts`);
    for (const specifier of importsOf(source)) {
      if (!mayImport(file, specifier, { isTest, isBot })) found.push(`${file} -> ${specifier}`);
    }
    if (isTest || isBot) continue;
    const visit = (node: ts.Node): void => {
      if (isOnlyType(node)) return;
      if (ts.isIdentifier(node)) {
        const { parent } = node;
        const isMemberName =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isBindingElement(parent) && parent.propertyName === node);
        // The global object is fine only to read some other name from.
        const readsOther =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          !NETWORK_GLOBALS.includes(parent.name.text);
        if (
          !isMemberName &&
          (NETWORK_GLOBALS.includes(node.text) ||
            (GLOBAL_OBJECTS.includes(node.text) && !readsOther)) &&
          isGlobal(node)
        ) {
          found.push(`${file} -> the global ${node.text}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

test("plugins import only what they may, and send requests through api.fetch", () => {
  assert.deepEqual(
    violations(readCode(PLUGIN_CODE), imBots()),
    [],
    "CONTRIBUTING.md says what a plugin's code may use",
  );
});

test("a folder that lost its code is found", () => {
  assert.throws(() => readCode(["plugins", "sdk/source"]), /there is no code in sdk\/source\//);
});

/** The bots among the made-up plugins here. */
const bots = ["plugins/one-bot", "community/me/chat", "templates/im-bot"];

test("what a plugin, a bot, the SDK and their tests need is allowed", () => {
  const plugin = `
    import { isDeepStrictEqual } from "node:util";
    import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
    import { createThing } from "@ai-sdk/thing";
    import manifest from "../athena-plugin.json";
    import { helper } from "../../../shared/ai-sdk/helper";
    interface Options { fetch?: typeof fetch; other: typeof globalThis.fetch }
    export interface Socket extends WebSocket, globalThis.EventSource { id: string }
    export class Fake implements WebSocket, globalThis.EventSource {}
    export class Queue extends Map<WebSocket, typeof fetch> {}
    export const viaApi = (api: AthenaPluginApi) => api.fetch("https://a.example");
    export const viaDraft = ({ fetch }: Options) => fetch!("https://a.example");
    export const renamed = ({ fetch: send }: Options) => send;
    export const passed = (send: Options) => createThing({ fetch: send.fetch });
    export const id = globalThis.crypto.randomUUID();
  `;
  const bot = (shared: string) => `
    import WebSocket from "ws";
    import { request } from "${shared}/im/http";
    export const socket = new WebSocket("wss://a.example");
    export const asked = globalThis.fetch("https://a.example");
  `;
  const files = {
    "plugins/one/src/index.ts": plugin,
    "plugins/one/src/index.test.ts": `${plugin}
      import { readFileSync } from "node:fs";
      import { harness } from "../../../test-support/harness";
      globalThis.fetch = () => { throw new Error("unexpected request"); };`,
    "plugins/one-bot/src/index.ts": bot("../../../shared"),
    "plugins/one-bot/src/test-support.ts": 'import { createServer } from "node:http";',
    "plugins/one-bot/src/index.test.ts": 'import { fake } from "./test-support";',
    "community/me/chat/src/index.ts": bot("../../../../shared"),
    "templates/im-bot/src/index.ts": 'import WebSocket from "ws";',
    "shared/im/http.ts": 'import { record } from "../record";',
    "sdk/src/version.ts": 'import { createHash } from "node:crypto";',
    "sdk/src/version.test.ts": 'import { a } from "@phi-ai/athena-plugin-sdk/version";',
    "sdk/src/im-helpers/index.ts": 'import { Lexer } from "marked";',
  };
  assert.deepEqual(violations(new Map(Object.entries(files)), bots), []);
});

/** What is done -> the file that does it, its code, and what is found. */
const refused: Record<string, [file: string, code: string, what: string]> = {
  "a plugin that imports another plugin": [
    "plugins/one/src/a.ts",
    'import { b } from "../../two/src/b";',
    "../../two/src/b",
  ],
  "a plugin that imports one whose name starts with its own": [
    "plugins/one/src/a.ts",
    'import { b } from "../../one-bot/src/b";',
    "../../one-bot/src/b",
  ],
  "a bot that imports another bot": [
    "plugins/one-bot/src/a.ts",
    'import { b } from "../../two-bot/src/b";',
    "../../two-bot/src/b",
  ],
  "a community plugin that imports one of ours": [
    "community/me/one/src/a.ts",
    'import { b } from "../../../../plugins/two/src/b";',
    "../../../../plugins/two/src/b",
  ],
  "a community plugin that imports another of its author": [
    "community/me/one/src/a.ts",
    'import { b } from "../../two/src/b";',
    "../../two/src/b",
  ],
  "a template that imports another template": [
    "templates/tool/src/a.ts",
    'import { b } from "../../im-bot/src/index";',
    "../../im-bot/src/index",
  ],
  "a test that imports another plugin": [
    "plugins/one/src/a.test.ts",
    'import { b } from "../../two/src/b";',
    "../../two/src/b",
  ],
  "shared code that imports a plugin": [
    "shared/a.ts",
    'import { one } from "../plugins/one/src/index";',
    "../plugins/one/src/index",
  ],
  "a plugin that reads the SDK by its path": [
    "plugins/one/src/a.ts",
    'import { b } from "../../../sdk/src/version";',
    "../../../sdk/src/version",
  ],
  "a plugin that imports the tools": [
    "plugins/one/src/a.ts",
    'import { packPlugin } from "../../../tools/pack.mts";',
    "../../../tools/pack.mts",
  ],
  "a plugin that imports what the tests share": [
    "plugins/one/src/a.ts",
    'import { harness } from "../../../test-support/harness";',
    "../../../test-support/harness",
  ],
  "a plugin that imports its own test": [
    "plugins/one/src/a.ts",
    'import { b } from "./b.test";',
    "./b.test",
  ],
  "a plugin that exports a shared test": [
    "plugins/one/a.ts",
    'export * from "../../shared/a.test.ts";',
    "../../shared/a.test.ts",
  ],
  "a bot that imports its stand-in of the platform": [
    "plugins/one-bot/src/a.ts",
    'import { fake } from "./test-support";',
    "./test-support",
  ],
  "a plugin that imports another module of Node": [
    "plugins/one/src/a.ts",
    'import { readFileSync } from "node:fs";',
    "node:fs",
  ],
  "a plugin that imports a package later": [
    "plugins/one/src/a.ts",
    'export const a = import("left-pad");',
    "left-pad",
  ],
  "a plugin that requires a package": [
    "plugins/one/src/a.cjs",
    'exports.a = require("left-pad");',
    "left-pad",
  ],
  "a plugin that takes a type from a package": [
    "plugins/one/src/a.ts",
    'export type A = import("left-pad").A;',
    "left-pad",
  ],
  "a test that imports a package": [
    "plugins/one/src/a.test.ts",
    'import pad = require("left-pad");',
    "left-pad",
  ],
  "a plugin that is no bot and imports ws": [
    "plugins/one/src/a.ts",
    'import WebSocket from "ws";',
    "ws",
  ],
  "a plugin that is only called a bot": [
    "community/me/two-bot/src/a.ts",
    'import WebSocket from "ws";',
    "ws",
  ],
  "a plugin that calls the global fetch": [
    "plugins/one/src/a.ts",
    'export const a = () => fetch("https://a.example");',
    "the global fetch",
  ],
  "JavaScript that calls the global fetch": [
    "plugins/one/src/a.mjs",
    'export const a = () => fetch("https://a.example");',
    "the global fetch",
  ],
  "a plugin that hands the global fetch on": [
    "plugins/one/src/a.ts",
    "export const a = { fetch };",
    "the global fetch",
  ],
  "a plugin that reads fetch from the global object": [
    "plugins/one/src/a.ts",
    "export const a = globalThis.fetch;",
    "the global globalThis",
  ],
  "a plugin that takes fetch out of the global object": [
    "plugins/one/src/a.ts",
    "export const { fetch: a } = globalThis;",
    "the global globalThis",
  ],
  "a plugin that opens a WebSocket": [
    "plugins/one/src/a.ts",
    'export const a = new WebSocket("wss://a.example");',
    "the global WebSocket",
  ],
  "a plugin that makes an XMLHttpRequest": [
    "plugins/one/src/a.ts",
    "export const a = new XMLHttpRequest();",
    "the global XMLHttpRequest",
  ],
  "a plugin that opens an EventSource": [
    "plugins/one/src/a.ts",
    'export const a = new EventSource("https://a.example");',
    "the global EventSource",
  ],
  "a class that extends WebSocket": [
    "plugins/one/src/a.ts",
    "export class A extends WebSocket {}",
    "the global WebSocket",
  ],
  "a class that extends WebSocket and implements a type": [
    "plugins/one/src/a.ts",
    "export class A extends WebSocket implements EventSource {}",
    "the global WebSocket",
  ],
  "a class without a name that extends EventSource": [
    "plugins/one/src/a.ts",
    'export const a = new (class extends EventSource {})("https://a.example");',
    "the global EventSource",
  ],
  "a class that extends the WebSocket of the global object": [
    "plugins/one/src/a.ts",
    "export class A extends globalThis.WebSocket {}",
    "the global globalThis",
  ],
  "a class that extends what a call with fetch returns": [
    "plugins/one/src/a.ts",
    "export class A extends made(fetch) {}",
    "the global fetch",
  ],
  "a plugin that gives the global fetch a type argument": [
    "plugins/one/src/a.ts",
    "export const a = fetch<string>;",
    "the global fetch",
  ],
  "shared code that calls the global fetch, even for bots": [
    "shared/im/a.ts",
    'export const a = () => fetch("https://a.example");',
    "the global fetch",
  ],
  "the SDK importing a vendor's package": [
    "sdk/src/a.ts",
    'import { createThing } from "@ai-sdk/thing";',
    "@ai-sdk/thing",
  ],
  "the SDK importing shared code": [
    "sdk/src/a.ts",
    'import { helper } from "../../shared/helper";',
    "../../shared/helper",
  ],
  "the SDK importing marked outside im-helpers": [
    "sdk/src/a.ts",
    'import { Lexer } from "marked";',
    "marked",
  ],
  "im-helpers importing a part of marked": [
    "sdk/src/im-helpers/a.ts",
    'import { thing } from "marked/lib/thing";',
    "marked/lib/thing",
  ],
};

for (const [what, [file, code, found]] of Object.entries(refused))
  test(`${what} is found`, () => {
    assert.deepEqual(violations(new Map([[file, code]]), bots), [`${file} -> ${found}`]);
  });

/** The packages of our scope that anybody can have. */
const PUBLIC_PACKAGES = ["athena-plugin-sdk", "athena-plugin-shared", "athena-plugin-tools"];

/** The other packages of our scope that a text names. */
const unknownPackages = (text: string): string[] =>
  [...text.matchAll(/@phi-ai\/([\w~-]+(?:\.[\w~-]+)*)/g)]
    .filter(([, name]) => !PUBLIC_PACKAGES.includes(name!))
    .map(([found]) => found);

test("no file names a package of our scope that others cannot have", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    // One that is deleted is listed until the commit.
    .filter((file) => file && existsSync(path.join(root, file)));
  assert.ok(files.includes("package.json"));
  assert.deepEqual(
    files.flatMap((file) => {
      const bytes = readFileSync(path.join(root, file));
      if (bytes.includes(0)) return [];
      return unknownPackages(bytes.toString("utf8")).map((found) => `${file} -> ${found}`);
    }),
    [],
  );
});

test("a package of our scope that others cannot have is found", () => {
  // Put together here, or the test above would find this file.
  const scope = "@phi-ai";
  for (const name of [
    "made-up",
    "athena-plugin",
    "athena-plugin-sdk-more",
    "athena-plugin-sdk.more",
  ])
    for (const entry of ["", "/entry"])
      assert.deepEqual(unknownPackages(`import "${scope}/${name}${entry}";`), [`${scope}/${name}`]);
  for (const name of PUBLIC_PACKAGES)
    assert.deepEqual(
      unknownPackages(`import "${scope}/${name}/entry"; // This is ${scope}/${name}.`),
      [],
    );
});
