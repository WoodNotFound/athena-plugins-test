# Athena plugins

> **This repository has moved to [phidotcc/phiathena-plugins](https://github.com/phidotcc/phiathena-plugins).** It was a test of how the plugins are published, and nothing new is published here. It stays only for the test builds of Athena that still read it.

English | [简体中文](README.zh_CN.md)

The plugins of [Athena](https://phibrowser.com), an agent for the Mac. Most are
model providers: each one connects Athena to one vendor or to a server of your
own, with your own key. Others give Athena tools, such as searching the web.

## Using a plugin

In Athena, open **Settings → Plugins**, choose a plugin and enter your key. Athena
gets the list from this repository, checks our signature on it and keeps our
plugins up to date.

A package can also be downloaded from the
[releases](../../releases) and installed
from its file. It may be renamed: Athena reads what it is from its content.

## What is here

```text
├── plugins/<name>/             our plugins
├── community/<author>/<name>/  plugins by others
├── templates/                  plugins to copy and rename
├── shared/                     code more than one plugin uses
├── sdk/                        the interface between Athena and a plugin
├── tools/                      checks, packs, signs and publishes
├── test-support/, tests/       what the tests share, and tests of every plugin
├── order.json                  the order in which our plugins are shown
├── blocked.json                versions Athena must stop running
└── keys.json                   the public keys of our signature
```

## Working on it

You need Node.js 24 and pnpm.

```bash
pnpm install
pnpm test
pnpm package plugins/deepseek
```

The last one writes `dist/ai.phi.deepseek-<version>.athenapkg`. It has no signature,
so Athena does not install it: only we publish ids that start with `ai.phi.`. A
package of a plugin in `community/` can be installed from its file, after a
warning that nobody signed it.

- [Writing a model provider](docs/model-providers.md)
- [Writing a tool plugin](docs/tool-plugins.md)
- [Writing an IM bot plugin](docs/im-bot-plugins.md)
- [How packages are made, signed and published](docs/publishing.md)
- [Contributing](CONTRIBUTING.md)
- [Reporting a security problem](SECURITY.md)

## License

[Apache License 2.0](LICENSE). The names and icons of the services belong to
their owners; see [NOTICE](NOTICE).
