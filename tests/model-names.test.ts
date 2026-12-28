import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import { PLUGIN_CODE, readCode } from "../test-support/code";

// Models come and go, so code asks the vendor which there are. A name that has
// to be written down is data, in one place.

/**
 * How a model's name starts, with the organisation some services put before it
 * (`qwen/qwen3-32b`, `us.anthropic.claude-...`). Claude, Grok and MiniMax
 * models have their version in the name; `claude-code` and `grok-bot` are
 * programs, and `minimax-cn` is a vendor's key in models.dev.
 */
const modelPrefix = new RegExp(
  "^(?:" +
    [
      "jev-(?:[0-9]|latest$|preview$)",
      "(?:typesafe|google|openai|x-ai|anthropic|deepseek)/",
      "(?:[a-z0-9][a-z0-9._-]*[/.])?(?:" +
        [
          "(?:claude|grok|minimax)-[a-z-]*[0-9]",
          "(?:gpt|gemini|deepseek|glm|kimi|moonshot|mistral)-",
          "(?:mimo|text-embedding|jina|whisper)-|embedding-3",
          "qwen|llama|nemotron|cogview|imagen-",
        ].join("|") +
        ")",
    ].join("|") +
    ")",
  "i",
);

/** Where a plugin and the shared code write down the names they must know. */
const modelData = /^(?:plugins\/[^/]+|community\/[^/]+\/[^/]+|shared)\/src\/data\//;

/** The model names in a file's code, as `<file>:<line>:<column> "<name>"`. */
function modelNamesIn(file: string, text: string): string[] {
  if (file.endsWith(".test.ts") || modelData.test(file)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      modelPrefix.test(node.text)
    ) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(`${file}:${line + 1}:${character + 1} ${JSON.stringify(node.text)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("the check knows a model's name from other words", () => {
  const names = [
    "jev-1.14.0",
    "typesafe/jev-1.14",
    "claude-opus-5-6",
    "claude-3-5-sonnet-latest",
    "us.anthropic.claude-sonnet-5-20260101-v1:0",
    "gpt-4o-mini",
    "gemini-3-pro",
    "grok-5",
    "grok-code-fast-1",
    "qwen3-max",
    "qwen/qwen3-32b",
    "glm-5",
    "zai-org/GLM-5",
    "kimi-k3",
    "moonshot-v1-8k",
    "mistral-large-latest",
    "MiniMax-M3",
    "minimax-text-01",
    "deepseek-chat",
    "deepseek-ai/DeepSeek-V4",
    "mimo-v2-flash",
    "llama-3.3-70b-versatile",
    "nemotron-4-nano",
    "text-embedding-3-small",
    "embedding-3",
    "jina-embeddings-v4",
    "cogview-4",
    "imagen-4.0-generate-001",
    "whisper-large-v3",
  ];
  assert.deepEqual(
    names.filter((name) => !modelPrefix.test(name)),
    [],
  );
  const others = [
    "claude",
    "claude-code",
    "claude-stream-json",
    "claude-auth-status",
    // A family alone, as `plugins/jev-emulator/src/prompt.ts` asks for it.
    "gemini",
    "grok",
    "grok-bot",
    "kimi",
    "jina",
    "minimax",
    "minimax-cn",
    "mistral",
    "deepseek",
    "https://api.deepseek.com",
    "api.mistral.ai",
    "@ai-sdk/deepseek",
    "ollama",
    "imageName",
    "imageNotSupported",
  ];
  assert.deepEqual(
    others.filter((name) => modelPrefix.test(name)),
    [],
  );
});

test("a model name outside src/data is found", () => {
  const code = "export const a = 1;\nexport const model = `gpt-4o-mini`;\n";
  for (const file of [
    "plugins/one/src/index.ts",
    "plugins/one/data/models.ts",
    "community/me/one/src/index.ts",
    "shared/data/models.ts",
    "sdk/src/version.ts",
    "templates/tool/src/index.ts",
  ])
    assert.deepEqual(modelNamesIn(file, code), [`${file}:2:22 "gpt-4o-mini"`]);
  for (const file of [
    "plugins/one/src/data/models.ts",
    "community/me/one/src/data/models.ts",
    "shared/src/data/models.ts",
    "plugins/one/src/index.test.ts",
  ])
    assert.deepEqual(modelNamesIn(file, code), [], file);
});

test("code names no model outside src/data", () => {
  assert.deepEqual(
    [...readCode(PLUGIN_CODE)].flatMap(([file, text]) => modelNamesIn(file, text)),
    [],
    "move the names to the src/data/ folder of the plugin, or of shared/",
  );
});
