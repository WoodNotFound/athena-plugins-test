# Athena plugin tools

The command `athena-plugin` checks, packs, signs and publishes the plugins of a
repository:

```bash
athena-plugin package plugins/example     # one plugin, into dist/
athena-plugin package --all               # every plugin
athena-plugin check                       # packs all and compares them with the releases
athena-plugin release build <work>        # collects what is published, packs what is new
athena-plugin sign <work>                 # with the private key in PLUGIN_SIGNING_KEY
athena-plugin publish <upload|ready|confirm> <work>
```

It works on the repository in the current folder, or on the one after `--root`. Other
paths are from the current folder. The repository has its plugins in `plugins/*` and
`community/*/*`, and beside them `repository.json`, `keys.json`, `blocked.json` and
`order.json`; `package` needs none of these four.

Packing the same source with the same version of the tools gives the same bytes. The
tools have an SDK of their own to read manifests with. A plugin is packed with the
`@phi-ai/athena-plugin-sdk` that is installed for it, whose types and those of
`@phi-ai/athena-plugin-shared` need `"moduleResolution": "bundler"` in its
`tsconfig.json`.
