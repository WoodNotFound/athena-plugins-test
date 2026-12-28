# IM bot plugins

English | [简体中文](im-bot-plugins.zh_CN.md)

An IM bot plugin lets a person talk to Athena in a chat app, through a bot that is
theirs. It speaks the app's language and nothing else. Four to look at:
[`telegram-bot`](../plugins/telegram-bot) asks for updates over and over,
[`discord-bot`](../plugins/discord-bot) and [`feishu-bot`](../plugins/feishu-bot) keep a socket
open, and [`slack-bot`](../plugins/slack-bot) also streams its replies.

## Who does what

| Athena                                                               | The plugin                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Shows the form and keeps the tokens                                  | Says which fields there are, and checks the token with the platform |
| Makes the pairing codes and decides whose messages count             | Says who wrote, where, and whether the chat is a direct one         |
| Runs the conversation: the queue, `/stop`, the questions             | Hands over every message and every press of a button                |
| Decides what is sent, when, and to which chat                        | Sends it, in the platform's formatting                              |
| Turns voice into words and stores files                              | Downloads a file when asked                                         |
| Switches a bot on and off, and marks the one that gets notifications | Connects, reports how the connection is, stops when told            |

A plugin answers nobody by itself: no welcome, no "you are not allowed", no
commands of its own. Hand over what a stranger or a group writes, too. Athena
drops it without a word, which is what a stranger should get.

## Start from the template

1. Copy [`templates/im-bot`](../templates/im-bot) to `community/<author>/<name>/`.
   It is a whole bot for a chat app that does not exist, with a stand-in of that
   app in its test.
2. In `athena-plugin.json`, change `id` to `community.<author>.<name>`, `meta`
   and the channel. The id never changes after that: people's bots are saved
   under it.
3. Write the bot in `src/index.ts` and its tests beside it.
4. Write `README.md`, which is the introduction people read before they install
   (Chinese goes into `README.zh_CN.md`), and draw an `icon.svg`.

## The manifest

`contributes.imChannels` holds exactly one channel, and the plugin brings nothing
else.

| Field          | What it is                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hosts`        | Every host the bot connects to, 1 to 16. A name covers its subdomains. Files and sockets often come from other hosts than the API: list those too         |
| `fields`       | What a person fills in for each bot, with at least one `secret`. `steps` explains where to get it                                                         |
| `pairing.hint` | Where to send the code. With `prefix` (`"/start "` or `"/pair "`) Athena puts it before the code                                                          |
| `problems`     | What to tell the person, by the codes the plugin reports. English is required                                                                             |
| `appLink`      | The words on the button that opens what `driver.appLink` returns: `before-pairing` for something needed first, such as an invitation, or `always`         |
| `setup`        | For a platform where the person pastes something to make the bot. Athena asks for a name and a colour, and offers what `driver.setup` returns for copying |

There is no `id` in the channel: its name is the plugin's id, and it is registered
with `api.imChannels.register(api.plugin.id, driver)`. Short names such as
`telegram` belong to plugins Phi publishes. A plugin of anybody else that names
its channel is not installed, because it would be given the bots and tokens
people have there.

## The driver

`sdk/src/im-channel.ts` describes every part. What matters most:

- **`inspect`** checks what the person typed and says which bot it is. When it
  cannot, throw a `ChannelCheckError`: `invalid_token` (it does not look like
  one), `token_rejected`, `platform_unreachable` or `contact_not_found`.
- **`create`** makes one bot's connection. `runtime.start` begins and returns at
  once. `runtime.stop` ends it: abort what is under way, close sockets, clear
  timers. Athena waits ten seconds for it at most, and takes nothing from the
  bot afterwards.
- **`context.handle(event)`** gets every message and press. Await it, and catch
  what it throws, so that one bad message does not end the connection.
- **`context.saveCursor`** keeps where to go on, for a platform that can be asked
  for what was missed. Save it after each message that was handled, not once for
  a whole batch: an update can end the bot between two of them, and the new
  version starts from there.
- **`context.report`** says how the connection is. For a refused token report
  `failed` with a code from `problems` and stop trying. When somebody else is
  connected with the same token, the code is `conflict`; Athena has the words for
  it. For everything else report `connecting` and try again with `backoff`.
- **`chatFor(chatId, pairing)`** is where Athena writes. Every request in it takes
  `chatSignal(<the bot's own signal>, pairing)`, so that nothing more is sent once
  the person was unpaired or the bot stopped.
- **Texts are Markdown.** Turn them into the platform's own formatting, and if the
  platform refuses that, send plain text rather than nothing. Escape the platform's
  own signs, so that nothing Athena writes becomes a mention or a tag.
  `im-helpers` has `parseMarkdown`, `rewriteMarkdown`, `splitMarkdown` and
  `clipMarkdown`.
- **`sendButtons`** carries `data` as it is, and a press hands the same `data` and
  the message (`ref`) back. Athena checks who pressed.

### `userId` is the platform's fixed id

Whoever sends the pairing code becomes the bot's owner, and Athena knows them by
`userId` from then on. It must be an id the platform gives once and never to
another account. A name, a handle, an email address or a phone number is not one:
people change them, and somebody else can take them over. They would then be
talking to Athena in the owner's name. Put a name in `username`, which is only
shown.

`direct` is `true` only for a chat between that one person and the bot. When the
platform does not say, it is `false`.

## Why the plugin is given the token

Elsewhere Athena puts a key into a request itself, and the plugin does not see it.
A bot cannot work that way: it keeps a socket open, signs messages, or trades the
token for another. So `context.secrets` holds the tokens, and the plugin makes its
own connections.

For this reason:

- the page says before anything is typed that the plugin gets the token;
- Athena takes the tokens out of what the plugin logs, reports and throws, but do
  not count on it: log an error's name or code, not its message or a whole
  request, which may repeat what somebody wrote;
- send a token only to the platform, over `https` or `wss`, and follow no
  redirect with it. A download address the platform hands out may lead to
  another host: check it against your list first.

Athena does not stop a plugin from connecting to a host it did not list. That is
one of the things a review looks at.

## What a review looks at

1. **It connects only to its `hosts`,** and each of them belongs to the platform.
2. **It uses the platform's official API for bots.** Nothing that signs in as a
   person, imitates the platform's own app or scans a QR code to take over an
   account.
3. **Who somebody is comes from the platform's fixed id,** and `direct` from what
   the platform says of the chat.

It also needs what every plugin needs: an introduction that says what a bot costs
and whose servers the messages pass, tests, and an icon.

## Updates

When a new version is installed, Athena starts it first and lets the old one finish
what it is saying. Then it stops the old bot and starts the new one with the same
tokens and the last cursor; nobody pairs again. It waits ten minutes at most, and
a plugin that is switched off, blocked or uninstalled is stopped at once, so
`stop` can come in the middle of a reply. So:

- keep the names in `fields`: a bot that lacks a new required secret does not
  start;
- keep `userId`, `chatId` and what the cursor means;
- a version that asks the person for something new is a new major version.

## Tests

Start a stand-in of the platform on `127.0.0.1` and pass its address as `apiBase`;
the template's `src/index.test.ts` shows how. No test asks the real platform or
holds a real token. Test at least:

- a good token, a refused one, and a platform that does not answer;
- a message in a direct chat, and one in a group (`direct: false`);
- a picture, a voice message, buttons and a file, if the platform has them;
- that it goes on from the cursor, and that a lost connection comes back;
- that nothing is sent after `stop` or after the pairing ended;
- a token that is revoked while the bot runs.

## Try it in Athena

From the root of the repository:

```bash
pnpm package community/<author>/<name>
```

It writes `dist/<id>-<version>.athenapkg`. Install that file with **Settings →
Plugins → Install from File…**. Athena warns that it is not signed, as any
package you make yourself.

Use a bot you made for testing. Add it, pair it, and try a text, a picture, a voice
message, a question with buttons and `/stop`. Then write from another account and
in a group: both must get nothing. Most platforms allow a token only one
connection, so do not run it in two places.
