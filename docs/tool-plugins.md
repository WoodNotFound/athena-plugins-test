# Tool plugins

English | [简体中文](tool-plugins.zh_CN.md)

A tool plugin gives Athena something it can do: search the web, convert units,
add a task to a list. Athena decides by itself when to use a tool. Two plugins
to look at are [`unit-converter`](../plugins/unit-converter), which only computes, and
[`web-search`](../plugins/web-search), which asks a service with the person's key.

## Start from the template

1. Copy [`templates/tool`](../templates/tool) to `community/<author>/<name>/`.
2. In `athena-plugin.json`, change `id` to `community.<author>.<name>`, `meta`
   and the tools. The id never changes after that: people's settings are saved
   under it.
3. Write the tools in `src/index.ts` and their tests beside it.
4. Write `README.md`, which is the introduction people read before they install
   (Chinese goes into `README.zh_CN.md`), and draw an `icon.svg`.

## The manifest

```json
"engines": { "athenaPluginApi": "^1.1.0" },
"meta": { "name": { "en": "Rates" }, "category": "life" },
"contributes": {
  "toolSummary": "Look up currency exchange rates.",
  "tools": [
    {
      "name": "get_rate",
      "title": { "en": "Get exchange rate" },
      "description": "Returns today's rate between two currencies.",
      "effect": "read",
      "inputSchema": {
        "type": "object",
        "properties": { "from": { "type": "string" }, "to": { "type": "string" } },
        "required": ["from", "to"],
        "additionalProperties": false
      }
    }
  ]
}
```

| Field           | What it is                                                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta.category` | `search`, `content`, `life`, `development` or `other`                                                                                                                                                    |
| `toolSummary`   | One line in English, at most 200 characters. At first the model sees only this, and loads the tools when it needs them. Say what the tools are for, not that they are good                               |
| `name`          | Small letters, digits and `_`, at most 32 characters, starting with a letter                                                                                                                             |
| `title`         | What people see, before they install the plugin and when Athena asks them. English is required                                                                                                           |
| `description`   | For the model, in English, at most 1,000 characters: what the tool returns, what it does not do, what it costs                                                                                           |
| `effect`        | What the tool does to the world. See below                                                                                                                                                               |
| `investigation` | `true` when Athena may use the tool on its own. See below                                                                                                                                                |
| `inputSchema`   | A JSON Schema of type `object`, at most 16 KB, that refers to nothing outside, without `anyOf`, `oneOf`, `allOf`, `not` or `enum` at its top level. Use `enum` in a property where only some values work |

A plugin has 1 to 32 tools and nothing else: no models and no IM channel.
Each tool declared must be registered in `activate`, or the plugin does not
start.

## Which `effect` to choose

Athena goes by `effect` when it decides whether to ask the person first.

| `effect` | The tool                                             | What Athena does                                                                                                                                                                                                       |
| -------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`  | Computes here. It sends nothing and changes nothing  | Runs it                                                                                                                                                                                                                |
| `read`   | Reads from outside and changes nothing there         | Checks the input, then runs it                                                                                                                                                                                         |
| `write`  | Sends, makes, changes, deletes or pays for something | Runs it when the person clearly asked for just that, and otherwise asks. It always asks when the request came from an IM chat, or when the input names something, such as an id, that is not in the person's own words |

Ask what is different afterwards, not how the request looks. A `POST` that only
searches is `read`; a `GET` that deletes is `write`.

| Easy to get wrong                                                       | `effect` | Why                                                                                    |
| ----------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------- |
| Mark a message as read                                                  | `write`  | The person's mailbox is not as it was                                                  |
| Write a draft and return it, without saving it anywhere                 | `local`  | Nothing left the Mac and nothing was kept. If a service writes the draft, it is `read` |
| Save a draft in the person's account                                    | `write`  | There is something new in the account                                                  |
| Look something up in a service that counts each request against a quota | `read`   | Nothing is changed. Say what it costs in the introduction and in `description`         |
| Order or subscribe to something                                         | `write`  | It spends the person's money                                                           |
| Look something up, and add it when it is not there                      | `write`  | It may change something. Better make two tools of it                                   |

A tool that can do both is a `write`. Split it, so that reading does not wait
for an answer.

### When a new major version is needed

People are asked before they get a new major version. Make one when you

- change a tool from `local` or `read` to `write`, or add a `write` tool;
- remove or rename a tool, or require an input it did not need before;
- set `investigation` on a tool that did not have it;
- have a key given to the plugin itself (`givenToPlugin`) that was not before.

### `investigation`

Before Athena tells a person about something, it may look into it in the
background, where nobody is there to ask. It uses only tools with
`"investigation": true`, and a `write` tool cannot have it. Leave it out when a
use costs the person something, as `web-search` does.

## Writing a tool

```ts
api.tools.register("get_rate", async (input, { account, signal }) => {
  const pair = new URLSearchParams({ from: String(input.from), to: String(input.to) });
  const response = await api.fetch(
    { account, field: "apiKey", path: `/rate?${pair}` },
    { signal, secret: { key: "apiKey", in: "header", name: "authorization", prefix: "Bearer " } },
  );
  if (!response.ok) throw new Error(`The service answered with status ${response.status}.`);
  return { text: await response.text() };
});
```

- **Input.** Athena checks it against `inputSchema` first, and tells the model
  what is wrong with it. What a schema cannot say, the tool checks.
- **Requests** with a key go through `api.fetch`, which puts the key in and sends it
  only to the address in the field's `sendTo`. ["Requests"](model-providers.md#requests)
  has the details. Others may use the global `fetch`.
- **`signal`** is aborted when the person stops, and after 60 seconds. Pass it on
  to every request.
- **Answer.** Return `{ text }`, or `{ content }` with texts and at most four
  pictures (PNG, JPEG or WebP, up to 5 MB each). Return what the model needs, not
  everything the service said. `language` is the one Athena is shown in, for a
  service that answers in several.
- **Errors.** Throw an `Error` whose message says what went wrong and what can be
  done about it. The model reads it and tells the person. Only about the first
  200 characters are kept. Do not return a failure as a normal answer, and do not
  try a `write` again by yourself: it may have worked.
- **Settings.** While a required setting is empty, Athena does not offer the tools.

## Tests

`createTestApi` of `@phi-ai/athena-plugin-sdk/testing` gives a plugin what Athena
gives it, with Athena's rules for keys and addresses. The service is a function
that answers; no test asks the real one. `src/index.test.ts` of the template
shows how. Test at least a good answer, a refused key, and that a failure is
thrown. It does not check the input against `inputSchema`, nor that every tool is
registered; Athena does both.

## Try it in Athena

From the root of the repository:

```bash
pnpm package community/<author>/<name>
```

It writes `dist/<id>-<version>.athenapkg`. Install that file with **Settings →
Plugins → Install from File…**. Athena warns that it is not signed, as any
package you make yourself. After a change, make and install the package again.

Then ask Athena for something the tool is for, without naming the plugin: that
shows whether `toolSummary` says enough. For a `write` tool, ask once for exactly
what it does and once vaguely; the second time, Athena should ask you first.
