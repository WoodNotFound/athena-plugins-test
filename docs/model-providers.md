# Writing a model provider

English | [简体中文](model-providers.zh_CN.md)

A model provider connects Athena to one vendor: a person installs it, enters a
key, and chooses the vendor's models on the Models page. This is for interface
version 1.1. What the types say is in [`sdk/`](../sdk/README.md).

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
| `engines.athenaPluginApi` | `^1.0.0`, or `^1.1.0` where this guide says so                                        |
| `meta.name`               | At least `en`                                                                         |
| `meta.summary`            | One sentence, at most 80 characters, at least `en`                                    |
| `meta.category`           | `vendor`, `cloud` (many vendors), `local` (your own server) or `decision`             |
| `meta.icon`               | Leave it out: `icon.svg` or `icon.png` is found                                       |
| `main`                    | Any name. Packing makes one `index.mjs` and writes that                               |
| `settings`                | What a person fills in                                                                |
| `contributes.providers[]` | Usually one: `id`, `name`, `supports`, `offers`                                       |

`supports` lists the kinds of request the code answers and what it does with
[speech](#hearing-and-speaking), in the order the code registers them. `offers` is
what the page says the plugin is for: `chat`, `vision`, `embedding`, `image`,
`speech`, `listen`, `decision`.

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
  required, and each option has its own `value` and an `origin`: an `https`
  address without a path:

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

The form starts at the site of the stored key, or at the first option when there is
none. Another site needs its own key: a save for one without a key is refused when the
key is required, and otherwise takes the old key away. The code reads the choice
with `await account.settings.get()`, or lets Athena find the address: see
[Requests](#requests).

The `default` of a `url` is saved like an address the person typed. It must be an
`https` address, or an `http` one of `localhost` or a private IP address, or the
plugin does not install.

For more than one connection, such as two servers, put the fields in
`contributes.providers[].instances.fields`. Then models carry an `instanceId`, a
call has `call.instanceId`, and `validateInstance` does the check before a save.
Its `fetch(field, path, init)` takes the name of a `url` field, not an address. A
plugin with one server needs no connections: a `url` may stand in `settings` too.

### A plugin that needs its key itself

The code does not see a key: Athena puts it into the request. When the vendor
wants requests signed with the key, or its own package needs it, say so on the
field:

```json
"secretKey": { "type": "secret", "sendTo": "https://api.example.com", "givenToPlugin": true }
```

`account.secrets.get("secretKey")` then returns it; for the key of a connection,
give the `instanceId` too. This needs `engines.athenaPluginApi` `^1.1.0`.

- It returns `undefined` when no key is saved for the address in the settings. For
  a field without `givenToPlugin` it fails with `secret_not_given`.
- Only the fields of this plugin can be read, not the keys of another one.
- To check such a key before it is saved, use the `secret` that
  `validateSettings` and `validateInstance` are given: `await secret("secretKey")`.
- A person is told before the install, and a published plugin that begins to ask
  for a key needs a new major version.
- Ask for the key each time, as the person may have changed it. Never log, return
  or keep it. Athena takes a key it handed out from the plugin's log lines, errors,
  answers and what it saves, but that is only there for mistakes.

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
  `embeddings`, `image`, `transcribe`. What the vendor hears and speaks is added to
  the provider this returns, as `plugins/gemini/src/provider.ts` does.
- An SDK is asked for the size of a vector in `embedding.size`, its own options,
  or in `embedding.dimensions` when it has a common field for that.
- An SDK that wants a socket cannot have one here: `context` has only `fetch`.
- A new `@ai-sdk/*` package goes into `package.json` with its exact version.
- Throw an error of your own with a code as its message, such as
  `output_limit_unknown`. Any other message is replaced by the error's name: an
  SDK's can hold the whole conversation.

### Requests

A request with the person's key goes through `api.fetch`: Athena puts the key in, and
sends it only to the address it was saved for. The plugin does not need to read the
key:

```ts
api.fetch("https://api.example.com/v1/models", {
  account,
  secret: { key: "apiKey", in: "header", name: "authorization", prefix: "Bearer " },
});
```

- A fixed address must be a public `https` one. One the person typed is reached
  with `api.fetch({ account, field: "baseUrl", path: "/v1/models" }, …)`; only there
  are `http` and private addresses allowed, `http` only for a private one. When such
  an address begins to lead to another kind of network, a private one instead of a
  public one or the other way round, it is refused with `address_class_changed`.
- `field` may also be the key: `api.fetch({ account, field: "apiKey", path }, …)` asks
  the address its `sendTo` leads to, so the code need not know which site was
  chosen. `path` starts at that address and cannot lead to another.
- `api.fetch` refuses redirects.
- `optional: true` in `secret` lets a request go out without a key.
- The global `fetch` and `WebSocket` may be used too. Athena puts no key into such a
  request and does not check its address, so the rules above do not hold for it. A
  socket with the key is opened with `api.webSocket`.
- An AI SDK package used without `createAiSdkProvider` gets `api.fetch`, or a
  function that calls it, as its `fetch`. Without one it uses the global `fetch`,
  and its requests go out without the key. In tests `test-support/harness.ts` makes
  the global `fetch` throw, so that such an SDK is found.

### Models

`listModels` has ten seconds. `kinds` and `capabilities` decide where a model is
offered:

| Where                           | What it needs                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Conversation, Memory            | `responses`, and `tools` is not `false`                                                                      |
| Vision                          | `responses`, and `vision` is not `false`                                                                     |
| Safety check                    | `chat`                                                                                                       |
| Embeddings                      | `embeddings`, and `embeddingDimensions` is `1024` or not known                                               |
| Pictures                        | `image` or `images`                                                                                          |
| Dictation, and hearing in calls | `hearLive`, with `partials: true`                                                                            |
| Walkie-talkie, voice messages   | `hearFile` or `transcribe`                                                                                   |
| Putting podcasts into words     | `hearFile`, with `speakersUpToSeconds` of at least `7200`, and `maxSeconds` not below `7200` if it is stated |
| Reading aloud                   | `speak` or `speech`                                                                                          |
| Voices of calls                 | `speak`, with `streams: true`                                                                                |
| Voices of podcasts              | `speak`, with `direction: true`                                                                              |
| Decisions                       | `decisions`                                                                                                  |

- **Leave out what you do not know.** `false` takes a model away from a place.
- **Speech is the exception.** What is in the table for it stands in
  `capabilities.speech`, and `partials`, `speakersUpToSeconds`, `streams` and
  `direction` must be stated: without them the model is not offered there. See
  [Hearing and speaking](#hearing-and-speaking).
- Give every model `kinds`. A person can choose one without them, but Athena never
  picks it by itself. One that only makes vectors must not have `responses`.
- `describeModels` (`shared/vendor-models.ts`) fills in what the vendor's list
  leaves out, from models.dev and OpenRouter. Call
  `publicCatalogs(api).warm(options?.asked)` before you ask the vendor, and let its
  `PartialModelCatalogError` through.
- No model name in code. One that has to be written down goes to `src/data/`, with
  a comment that says why.

### Checking a key

`validateSettings` is asked before the plugin's own settings are saved, when the
key, the address it goes to or a required field changed. It has ten seconds.
Whatever it throws refuses the save, and what was stored stays. Use `checkKey`
(`shared/check-key.ts`):

```ts
validateSettings: ({ fetch }, account) =>
  checkKey(() => fetch("https://api.example.com/v1/key", { account, secret })),
```

- Use the `fetch` it is given: only that one has the key being saved.
- **First make sure that the request fails for a made-up key.** Some vendors let
  anyone read their list of models.
- A person sees `key_rejected`, `address_unreachable`, `vendor_unavailable` or
  `vendor_refused`, with the vendor's own message. Athena takes the key out of it
  and shortens it.
- 401 and 403 mean a wrong key; any 2xx and 429 mean a good one. For a vendor that
  answers in another way, `checkKey` takes `rejects` and `accepts`:
  `checkKey(send, { rejects: (status, body) => … })`.
- A plugin with a page of its own (`ui` in the manifest) puts the key and all other
  required fields into one `settings.set`. A save with only a part of them is refused
  with `required_field_missing`.
- `account.settings.set`, which the plugin calls itself, is not checked.

### Answers

- When `body.stream` is `true`, send each piece on as it comes.
- Give `call.signal` to every request: when a person stops, the vendor stops.
- Hand on a vendor's refusal with its status and its words.
- Do not try again and do not use another model. Athena decides that.
- When something cannot be done, say so. Never drop a picture or a tool silently.
- Vectors have 1024 numbers. The request does not say so; ask the vendor for them.

### Hearing and speaking

`supports` has three abilities for speech, each with a method of its name on the
provider. They need `engines.athenaPluginApi` `^1.1.0`.

| Ability    | What it does                                     | What Athena uses it for                 |
| ---------- | ------------------------------------------------ | --------------------------------------- |
| `hearLive` | Puts speech into words while a person speaks     | Dictation and calls                     |
| `hearFile` | Puts a whole recording into words                | Walkie-talkie, voice messages, podcasts |
| `speak`    | Says a text word for word. It needs `voices` too | Reading aloud, calls, podcasts          |

A plugin with an ability but not its method, or the other way round, does not
start. The types and what each call means are in `sdk/src/speech.ts`. Athena finds
where a sentence ends, interrupts, cuts texts up, tries again and plays; a plugin
does one piece of work at a time.

Two kinds of request do a part of this. Without `hearFile`, Athena uses `transcribe`
for walkie-talkie and voice messages; without `speak`, it uses `speech` for reading
aloud. They serve nothing else.

What a model can do goes into its `capabilities.speech`, and its `kinds` name the
abilities. The table under [Models](#models) says what each use asks for:

```ts
{
  id: "example-listen",
  kinds: ["hearLive"],
  capabilities: { speech: { hearLive: { partials: true, words: 100 } } },
}
```

- State `partials`, `speakersUpToSeconds`, `streams` and `direction` when the model can
  do it. One that is left out counts as missing, and the model is not offered for
  what needs it.
- `maxSeconds` and `languages` may be left out when you do not know them. Once
  `languages` is stated, the model is not offered to a person whose language is not
  in it. This is not checked for `transcribe` and `speech`.

The methods:

- **`hearLive`** gets one stretch of speech, of 20 seconds at most, as PCM16, mono,
  16 kHz. The end of `audio` asks for the final text. Each `partial` has the whole
  text of the stretch so far, and `final` comes once and last. When the vendor takes
  only whole recordings, leave `hearLive` out and write `hearFile`.
- **`hearFile`** reads the recording with `file.read()`, which starts over each time
  it is called. `file.path` is there only when the recording was on disk already:
  do not count on it, and never write sound to a file. `speakers` is only asked of
  a model whose `speakersUpToSeconds` says that it tells speakers apart.
- **`speak`** returns PCM16, mono, 24 kHz. `voice` is the id of one of `voices`;
  another one is an error and is never replaced. `speed` comes only within the
  model's `speed`. `direction` says in plain words how to say it, and the plugin
  turns it into what the vendor understands.
- `languages` has the likeliest first, and `words` the most important: take as many
  as fit.
- When `signal` is aborted, end the work.

What goes wrong is a `SpeechError` with one of these codes, so that Athena can tell
a refused key from a lost connection:

| Code           | When                                                               |
| -------------- | ------------------------------------------------------------------ |
| `key_rejected` | The vendor does not take the key                                   |
| `quota`        | The account has no more to spend, or has asked too often           |
| `unreachable`  | No answer, or a broken connection: worth another try               |
| `unsupported`  | The model cannot do this: the voice, language, length or file type |
| `refused`      | The vendor refused for another reason                              |

Its `detail` is for the log. Write the status and the vendor's code into it
(`429 concurrent_limit_exceeded`), never the vendor's message, which may repeat what
was said.

A socket with the person's key is opened with `api.webSocket(target, init)`. It
gives a `WebSocket` constructor for one address, by the rules of `api.fetch`;
Athena puts the key in. A vendor's package that takes a `webSocket` can be given it
too, with `PLACEHOLDER_KEY` as its key.

```ts
async hearLive(call) {
  const { account } = call;
  const Socket = await api.webSocket("wss://api.example.com", { account, secret });
  return hearOverSocket(new Socket("wss://api.example.com/v1/listen"), call, liveWire());
},
```

When the person changes or removes the key or the address, its sockets close and
the constructor throws `connection_changed`. So ask for a constructor each time you
connect, and give `account`: without it, the changed key of any account closes the
socket.

`shared/speech/` has what most plugins need:

- `live-socket.ts`: `hearOverSocket` runs one stretch over a socket. The plugin
  gives it a `LiveWire`: what the vendor says and wants to be told.
- `failures.ts`: `answered` turns a refused request into a `SpeechError` with the
  vendor's code and never its message.
- `at-once.ts`: `createAtOnce` keeps to the number of requests a vendor takes at
  once from one account, and asks again after a 429. A podcast, a reply read aloud
  and a call may ask at the same time without knowing of each other.
- `wav.ts`: `soundOfWav` turns a WAV file into the sound `speak` returns, whatever
  its rate.

`plugins/elevenlabs/` only hears and speaks, and uses the first three.

## Privacy

A plugin runs inside Athena and can do what Athena can do.

- Write no key, conversation or error object of the vendor to the log. Use
  `api.log`, never `console`.
- Send nothing to anybody but the vendor the person chose, and count nothing.
- Keep nothing of a person between two requests: one plugin serves every account.

## Introduction and icon

The introduction says in one sentence what it is, then getting started (with the
link to get a key), where it can be used, and cost and data. Use plain words and
name no models. Write only what you checked on the vendor's site, and say it when
the vendor trains on the data, serves only some countries or is only for trying
out. HTML and scripts are not shown. It has at most 256 KB.

The icon is under 64 KB and is shown on white. An SVG needs numeric `width` and
`height`, and path numbers that do not run together, which macOS cannot read.
Vendors' icons are in Lobe Icons (`npm pack @lobehub/icons-static-svg@1.107.0` in
an empty folder; do not add it to `package.json`). Take one that is not there from
the vendor's own website. This puts an icon in order:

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

For speech, `vendorSockets()` in `test-support/vendor-socket.ts` is the vendor's side
of a socket: give its `webSocket` to `createTestApi` or to the harness.
`test-support/wav.ts` makes WAV files.

`sdk/fixtures/requests/` has samples of what Athena sends and what plugins answer.
`test-support/requests.ts` says how to compare with them, and how to save an answer
again that changed on purpose.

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
