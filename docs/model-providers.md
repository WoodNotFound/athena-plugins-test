# Writing a model provider

English | [简体中文](model-providers.zh_CN.md)

A model provider connects Athena to one vendor: a person installs it, enters a
key, and chooses the vendor's models on the Models page. This is for interface
version 1.0. What the types say is in [`sdk/`](../sdk/README.md).

## Start from one that works

Copy `plugins/deepseek/` to `community/<author>/<name>/`: it is the shortest
provider for a vendor with an AI SDK package. For a vendor that speaks OpenAI's
Chat Completions, copy `plugins/nvidia/`. In a community folder the imports of
`shared/` are one level deeper (`../../../../shared/…`).

```text
<name>/
├── athena-plugin.json     what the plugin is
├── README.md              the introduction, in English
├── README.zh_CN.md        and in other languages, if you like
├── icon.svg or icon.png
├── images/                pictures in the introduction
├── assets.json            files over 5 MB, which are not in git
└── src/
    ├── index.ts           the manifest and `activate`
    ├── provider.ts
    ├── provider.test.ts
    └── data/              model names, when some must be written down
```

Then try it in Athena:

```bash
pnpm package community/<author>/<name>
```

writes a package to `dist/`. Install it with **Settings → Plugins → Install from
File…**. After a change, make and install the package again.

## athena-plugin.json

| Field                     | What to write                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `manifestVersion`         | `1`                                                                                   |
| `id`                      | `community.<author>.<name>`. It never changes: a person's settings are saved under it |
| `version`                 | Three numbers, `1.0.0`. Every published change needs a higher one                     |
| `engines.athenaPluginApi` | `^1.0.0`                                                                              |
| `meta.name`               | At least `en`                                                                         |
| `meta.summary`            | One sentence, at most 80 characters, at least `en`                                    |
| `meta.category`           | `vendor`, `cloud` (many vendors), `local` (your own server) or `decision`             |
| `meta.icon`               | Leave it out: `icon.svg` or `icon.png` is found                                       |
| `main`                    | Any name. Packing makes one `index.mjs` and writes that                               |
| `settings`                | What a person fills in                                                                |
| `contributes.providers[]` | Usually one: `id`, `name`, `supports`, `offers`                                       |

`supports` lists the kinds of request the code answers, in the order the code
registers them. `offers` is what the page says the plugin is for: `chat`,
`vision`, `embedding`, `image`, `speech`, `listen`, `decision`.

Texts can be given in `en`, `zh_CN`, `zh_TW`, `ja`, `ko`, `de`, `es`, `fr` and `nl`.
English is shown for one that is missing.

### Settings

| `type`                     |                                                       |
| -------------------------- | ----------------------------------------------------- |
| `secret`                   | A key. It needs `sendTo`                              |
| `url`                      | An address. `default` is what the form fills in       |
| `select`                   | One of `options`                                      |
| `text`, `number`, `switch` | `number` may have `min` and `max`                     |
| `modelChoice`              | A model of another provider that meets all of `needs` |

`sendTo` is the only address a key can go to; Athena sends it nowhere else:

- a fixed address: `"sendTo": "https://api.example.com"`;
- a `url` field beside it: `"sendTo": "baseUrl"`;
- a `select` beside it, for a vendor with more than one site. It must be
  required, and each option has its own `origin`:

```json
"site": {
  "type": "select",
  "required": true,
  "options": [
    { "value": "cn", "label": { "en": "China" }, "origin": "https://api.example.cn" },
    { "value": "intl", "label": { "en": "International" }, "origin": "https://api.example.com" }
  ]
},
"apiKey": { "type": "secret", "required": true, "sendTo": "site" }
```

Another site needs its own key: a save for one without a key is refused when the
key is required, and otherwise takes the old key away. The code reads the choice
with `await account.settings.get()`.

The code does not see a key: Athena puts it into the request. When the vendor
wants requests signed with the key, or its own package needs it, write
`"givenToPlugin": true` on the field. `account.secrets.get("apiKey")` then returns
it, or `undefined` when none is saved. This needs `engines.athenaPluginApi`
`^1.1.0`. A person is told before the install, and a published plugin that begins
to ask for a key needs a new major version. Ask for the key each time, and never
log, return or keep it.

For more than one connection, such as two servers, put the fields in
`contributes.providers[].instances.fields`. Then models carry an `instanceId`, a
call has `call.instanceId`, and `validateInstance` does the check before a save.

## The code

`src/index.ts` exports one object with the manifest and `activate`. `activate`
registers the provider, asks nobody, and ends within ten seconds.

```ts
import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createExampleProvider } from "./provider";

export const examplePlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createExampleProvider(api));
  },
};
```

### With an AI SDK package

`createAiSdkProvider` (`shared/ai-sdk/provider.ts`) is the whole provider. It turns
requests into calls of the SDK's model and back, puts the key on the request, and
hands on what the vendor says when it refuses. A plugin gives it the vendor's
address, its models, and what they do not accept (`rules`, in
`shared/ai-sdk/rules.ts`):

```ts
const key = { key: "apiKey", name: "authorization", prefix: "Bearer " };

export function createExampleProvider(api: AthenaPluginApi): PluginProvider {
  const catalogs = publicCatalogs(api);
  return createAiSdkProvider(api, {
    id: "example",
    address: () => "https://api.example.com/v1",
    language: (model, context) =>
      createOpenAICompatible({
        name: "example",
        apiKey: PLACEHOLDER_KEY,
        baseURL: context.baseUrl,
        fetch: context.fetch(key),
        includeUsage: true,
        supportsStructuredOutputs: true,
      })(model),
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    async listModels(context, { asked }) {
      catalogs.warm(asked);
      const response = await context.fetch(key)(`${context.baseUrl}/models`);
      if (!response.ok) throw new Error(`models_http_${response.status}`);
      // Read the list and pass it through describeModels.
    },
    check: (context) => checkKey(() => context.fetch(key)(`${context.baseUrl}/key`)),
  });
}
```

- Always give the SDK `PLACEHOLDER_KEY`, `context.baseUrl` and `context.fetch`.
  Without one of them it reads the environment, or goes around Athena. Athena
  writes the real key; every other key or login header the SDK adds is removed.
- For an address the person types, `address` is `{ field: "baseUrl", path: "/v1" }`,
  and the key is `optional` when the server may have none.
- `context.fetch` sends the key to the vendor's origin alone. A GET to another
  https origin is a download: no headers, at most 20 MB. Anything else is refused.
- `supports` follows from the models given, in the order `responses`, `chat`,
  `embeddings`, `image`, `speech`, `transcribe`.
- Throw an error of your own with a code as its message, such as
  `output_limit_unknown`. Any other message is replaced by the error's name: an
  SDK's can hold the whole conversation.

### Requests

Every request goes through `api.fetch`, never the global `fetch`. The plugin does
not need to read the key:

```ts
api.fetch("https://api.example.com/v1/models", {
  account,
  secret: { key: "apiKey", in: "header", name: "authorization", prefix: "Bearer " },
});
```

- A fixed address must be a public `https` one. One the person typed is reached
  with `api.fetch({ account, field: "baseUrl", path: "/v1/models" }, …)`; only there
  are `http` and private addresses allowed, `http` only for a private one.
- Redirects are refused.
- `optional: true` in `secret` lets a request go out without a key.

### Models

`listModels` has ten seconds. `kinds` and `capabilities` decide where a model is
offered:

| Where                | What it needs                                                  |
| -------------------- | -------------------------------------------------------------- |
| Conversation, Memory | `responses`, and `tools` is not `false`                        |
| Vision               | `responses`, and `vision` is not `false`                       |
| Safety check         | `chat`                                                         |
| Embeddings           | `embeddings`, and `embeddingDimensions` is `1024` or not known |
| Pictures             | `image` or `images`                                            |
| Voice                | `speech`                                                       |
| Dictation            | `transcribe`                                                   |
| Decisions            | `decisions`                                                    |

- **Leave out what you do not know.** `false` takes a model away from a place.
- Give every model `kinds`. One that only makes vectors must not have `responses`.
- `describeModels` (`shared/vendor-models.ts`) fills in what the vendor's list
  leaves out, from models.dev and OpenRouter. Call
  `publicCatalogs(api).warm(options?.asked)` before you ask the vendor, and let its
  `PartialModelCatalogError` through.
- No model name in code. One that has to be written down goes to `src/data/`, with
  a comment that says why.

### Checking a key

`validateSettings` is asked before a key is saved. Whatever it throws refuses the
save, and what was stored stays. Use `checkKey` (`shared/check-key.ts`):

```ts
validateSettings: ({ fetch }, account) =>
  checkKey(() => fetch("https://api.example.com/v1/key", { account, secret })),
```

- Use the `fetch` it is given: only that one has the key being saved.
- **First make sure that the request fails for a made-up key.** Some vendors let
  anyone read their list of models.
- A person sees `key_rejected`, `address_unreachable`, `vendor_unavailable` or
  `vendor_refused`, with the vendor's own message.

### Answers

- When `body.stream` is `true`, send each piece on as it comes.
- Give `call.signal` to every request: when a person stops, the vendor stops.
- Hand on a vendor's refusal with its status and its words.
- Do not try again and do not use another model. Athena decides that.
- When something cannot be done, say so. Never drop a picture or a tool silently.
- Vectors have 1024 numbers. The request does not say so; ask the vendor for them.

## Privacy

A plugin runs inside Athena and can do what Athena can do.

- Write no key, conversation or error object of the vendor to the log. Use
  `api.log`, never `console`.
- Send nothing to anybody but the vendor the person chose, and count nothing.
- Keep nothing of a person between two requests: one plugin serves every account.

## Introduction and icon

The introduction says in one sentence what it is, then getting started (with the
link to get a key), where it can be used, and cost and data. Write only what you
checked on the vendor's site, and say it when the vendor trains on the data,
serves only some countries or is only for trying out. HTML and scripts are not
shown. It has at most 256 KB.

The icon is under 64 KB and is shown on white. An SVG needs numeric `width` and
`height`, and path numbers that do not run together, which macOS cannot read.
Vendors' icons are in Lobe Icons (`npm pack @lobehub/icons-static-svg@1.107.0` in
an empty folder); this puts one in order:

```bash
node tools/tidy-svg.mjs <downloaded>.svg <plugin folder>/icon.svg
```

Add where it comes from to `NOTICE`.

## Large files

A file over 5 MB is not in git. `assets.json` lists it, and packing downloads it:

```json
{
  "files": [
    {
      "path": "bin/helper",
      "url": "https://downloads.example.com/helper-1.2.0",
      "size": 48210944,
      "sha256": "<64 hex digits>",
      "executable": true
    }
  ]
}
```

A package has at most 64 MB and 10,000 files.

## Tests

`createTestApi` (`@phi-ai/athena-plugin-sdk/testing`) gives a plugin what Athena
gives it, with Athena's rules for keys and addresses. The vendor is a function
that answers. `test-support/harness.ts` does this for an AI SDK provider. No test
uses a real key, a real vendor or a person's data.

Before you open a pull request, try these in Athena with your own key:

- a made-up key is refused, with words a person understands;
- each model is offered only where it works;
- stopping in the middle of an answer stops it at once;
- two tool calls in a row, and then one more question;
- everything `offers` names;
- with no credit left, the vendor's reason is shown.

## Installing says no

| Code                         | Why                                                           |
| ---------------------------- | ------------------------------------------------------------- |
| `package_not_ours`           | The id starts with `ai.phi.` and the package has no signature |
| `package_tampered`           | The package was changed or damaged                            |
| `package_blocked`            | This version is blocked                                       |
| `secret_send_to_required`    | A `secret` has no `sendTo`                                    |
| `provider_supports_mismatch` | `supports` differs between the manifest and the code          |
| `secret_origin_mismatch`     | A request goes somewhere else than `sendTo`                   |
| `redirect_forbidden`         | The vendor redirects: write the final address                 |
