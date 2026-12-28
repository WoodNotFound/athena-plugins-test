# Contributing

Thank you for helping. Mistakes in our plugins, new vendors and your own plugins
are all welcome.

- **A mistake in a plugin**: open an issue with the plugin's version and what the
  vendor said, or a pull request. Leave out keys and conversations.
- **Your own plugin**: it goes to `community/`; read
  [community/README.md](community/README.md), and the guide for what it brings:
  [docs/model-providers.md](docs/model-providers.md),
  [docs/tool-plugins.md](docs/tool-plugins.md) or
  [docs/im-bot-plugins.md](docs/im-bot-plugins.md).
- **`shared/`, `sdk/` and `tools/`**: open an issue first. A change here can
  concern every plugin and Athena itself.

## Before you open a pull request

```bash
pnpm install
pnpm format
pnpm lint
pnpm type-check
pnpm test
pnpm check
```

`pnpm check` packs every plugin and compares it with what is published. It says
which plugins need a higher version, and which change needs a new major one.

## Rules for the code

- A plugin uses its own folder, `shared/`, the SDK, `@ai-sdk/*` and `node:util`; a
  bot for a chat app also uses `ws`. It never uses another plugin. Its tests may use
  all of Node's own modules.
- Dependencies have exact versions, and nothing they bring runs during the
  install.
- No model name in code outside `src/data/`, no `console`. Only a bot uses the global
  `fetch` or a `WebSocket`.
- A test uses no real key, no real vendor and no person's data.
- Code, comments and commit messages are in English.

Contributions are under the [Apache License 2.0](LICENSE).
