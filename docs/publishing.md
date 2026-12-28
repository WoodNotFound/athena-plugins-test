# Packages, signatures and publishing

For those who publish, and for anybody who wants to check what we do.

## A package

An `.athenapkg` is a ZIP with another ending; renamed to `.zip` it opens anywhere.
Packing the same source gives the same bytes. `athena-plugin.json` is at the top,
beside `index.mjs`, the introductions, the icon and `LICENSES.txt`.

The ZIP's comment holds the signature:

```json
{ "format": 1, "key": "primary", "signature": "<base64>" }
```

It is an Ed25519 signature over the text `athenapkg-v1`, a zero byte, and the
whole ZIP with an empty comment. The name of the file is not part of it.

## The list

`v1/index.json` on this repository's site has every plugin with its newest versions and the SHA-256 of each package, and the blocked versions. Its
text is signed too:

```json
{ "key": "primary", "signature": "<base64>", "index": "<the list, as text>" }
```

`serial` is the time the list was made, in seconds, and Athena takes none that is
older than the one it has. Beside the list are the introductions and icons, which are shown
before a plugin is installed.

An entry says what the plugin brings (`kind`) and, for a connected service or an
IM channel, which one (`service`, `channel`). These stay the same in every version.
A version names the keys the plugin is given itself (`givenToPlugin`); Athena puts
all other keys on the requests and the plugin never sees them. A package that is
given a key the list does not name is not installed.

## Publishing

[`repository.json`](../repository.json) names the repository the packages are
released in and the site the list is on. No code and no workflow has them.

A merge into `main` runs [`publish.yml`](../.github/workflows/publish.yml):

1. **Test** runs the tests and loads every package. It runs the plugins' code, so
   nothing it makes is used.
2. **Build** downloads every published package and packs what is new. It runs
   code of our dependencies, so it has no key and may write nothing.
3. **Sign** has the private key. It installs nothing and runs no plugin. It signs
   only new versions of plugins in this repository, whose manifest, introductions
   and icon are the reviewed ones. It cannot compare the code itself.
4. **Upload** puts the packages into the releases.
5. **Deploy** puts the new list online and waits until people get it.

The last three run only `tools/dist/sign.mjs` and `tools/dist/publish.mjs`, which
were reviewed and committed. After a change of `tools/sign.mts`,
`tools/publish.mts` or what they import, run `pnpm build:dist` and commit both.
The check of a pull request compares them.

Until the last step people have the list from before. When a step fails, start
the failed jobs again: a package that is there already is used again when it is
the same, and stops the run when it is not. Only the run of the newest commit on
`main` goes through, and no list replaces a newer one, so an old run that is
started again cannot free a blocked version.

## Trying plugins in Athena first

```bash
pnpm local-store                            # every plugin
pnpm local-store plugins/groq               # only these
```

It packs the plugins as they are in the checkout, signs them with a key made for this
run, and serves them with a list of their own, only to this computer. It prints
`PHI_PLUGIN_STORE_URL` and `PHI_PLUGIN_STORE_KEYS`: an Athena that runs from its
sources and is started with both takes its plugins from there. The packaged Athena has
its own two built in and does not read these.

Run it again after a change. `--port` is for when 8791 is in use. Ctrl+C ends it, and
nothing stays behind. It reads no release and writes nothing into the repository.

## The packages for others

Here the plugins use the sources of `sdk/`, `shared/` and `tools/`. Others use them as
packages, which are releases of this repository and not on npm:

| Package                        | What it is for                                                                                                                      | Release             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `@phi-ai/athena-plugin-sdk`    | The interface between Athena and a plugin: Athena and every plugin use it                                                           | `sdk-v<version>`    |
| `@phi-ai/athena-plugin-shared` | The code in `shared/`, for plugins in another repository. Every file is an entry, such as `/ai-sdk/provider`                        | `shared-v<version>` |
| `@phi-ai/athena-plugin-tools`  | The command `athena-plugin`, which checks, packs, signs and publishes the plugins of any repository. It has its own copy of the SDK | `tools-v<version>`  |

A `package.json` names the address of the `.tgz` in the release, and the lockfile keeps
its checksum. TypeScript finds the types only with `"moduleResolution": "bundler"`.

`pnpm build:packages` makes all three in `packages/`, or only those it is given:
`pnpm build:packages sdk`. The tests install them in an empty folder and pack plugins
there.

To release one, raise the version in its `package.json`, merge, and start
[`packages.yml`](../.github/workflows/packages.yml) on `main` for it:

1. **Test** runs all tests. Nothing it makes is used.
2. **Build** makes the package. It may write nothing.
3. **Release** makes the tag on the commit the run is for, then the release with the
   package. It installs nothing.

A tag that is there already ends the run, so the workflow never replaces a release.
Somebody who may write to the repository still can, by hand; do not, and raise the
version instead. When the run stops between the tag and the release, delete the tag and
start it again.

No plugin of this repository contains the version of a package, so raising it changes
none. A change of the code in `sdk/` or `shared/` still does, as below.

## Versions

- A change of a plugin needs a higher version, also when only `shared/` or `sdk/`
  changed. The check names the plugins.
- An update inside a major version is installed without asking. So these need a new
  major version, and the check finds them:
  - **Fields**: one that is gone, has another type or is newly required; another
    address for a key; another `default` of a `url`; an option of a `select` that is
    gone or has another address; a `number` that takes fewer numbers; a
    `modelChoice` that needs more of a model.
  - **Providers**: one that is gone, no longer has one of its abilities, or starts
    or stops having connections.
  - **Tools**: one that is gone, a new or old one that now changes things, one that
    may now be used in investigations, or an input that is newly required.
  - **Others**: a new host of an IM channel, a data source that now watches the
    accounts, and a key the plugin is newly given itself.
- Data the plugin saved itself in another form needs one too; no check sees that.
- The kind of a plugin, and the service or IM channel it is for, never change. No
  version may do that: it is another plugin.
- `sdk/` has two versions, for two things:
  - `PLUGIN_API_VERSION` in `sdk/src/athena-plugin.ts` is the version of the
    interface. Athena has one, and `engines.athenaPluginApi` of a plugin says which
    ones it works with. What only adds to the interface raises the minor version;
    what breaks a plugin raises the major one. A mere fix does not raise it.
  - `version` in `sdk/package.json` is the version of the package, and every release
    of it needs a higher one. A mere fix raises only this one, by its last number. A
    new version of the interface raises it too, by its minor or major number.
- No code compares the two, and they need not be equal. The range for the SDK in the
  `peerDependencies` of `shared/package.json` must take the version of the package.

## Blocking a version

Add it to `blocked.json` and merge:

```json
[
  {
    "id": "ai.phi.example",
    "versions": ["1.0.0"],
    "reason": { "en": "It sends keys to a wrong address.", "zh_CN": "它会把 Key 发到错误的地址。" }
  }
]
```

A version that has no release here is taken for a typing error: `pnpm check` and the
release stop. The exception is a version somebody signed with a stolen key. It is
only on people's computers, or its release was deleted, and still has to be
blocked. Give it an entry of its own with `"unpublished": true`:

```json
{
  "id": "ai.phi.example",
  "versions": ["1.0.7"],
  "reason": { "en": "It was not made by us.", "zh_CN": "这个版本不是我们发布的。" },
  "unpublished": true
}
```

It concerns every version of its entry, and none of them is looked for any more, so
do not use it for a version that was released. It only changes this check: the
versions are in the list like any other blocked ones, and the list does not say
that they were unpublished.

Athena stops the blocked versions as soon as it has the new list, and installs a fixed
one if there is one. A blocked version is never published again: raise the version.

## The keys

`node tools/generate-key.mts primary --out <file>` makes a key and prints its
public half, which goes to `keys.json` and into Athena. `primary` is in the
`publish` environment as `PLUGIN_SIGNING_KEY`; `backup` is only in a password
manager.

When `primary` is lost or stolen:

1. Take it out of the `publish` environment, and find out how it got away.
2. Compare the releases with the last list you know is good (the `signed` file of
   its run, or the site's history), and delete every release that is not from
   `main`. A package signed with the stolen key looks like ours, so what stays
   here is listed again.
3. Put `backup` in its place, set the environment's variable
   `PLUGIN_SIGNING_KEY_NAME` to `backup`, and run the workflow.
4. Once Athena has seen a list signed with `backup`, it never takes one of
   `primary` again, whatever its `serial`.
5. Replace both keys, as below.

Between the theft and the new list we cannot protect anybody.

### Replacing both keys

1. Make two new keys. Publish an Athena that has the new public ones, and wait
   until most people have it: **an older Athena takes no list and no package from
   the new keys.** It keeps its plugins and its last list, and gets no update and
   no new block. The new Athena takes nothing from the old keys in turn, so weigh
   the two when you choose the day of the next steps.
2. In one pull request, put the new public keys into `keys.json`, move the old
   ones to its list `retired`, and raise the version of every plugin: a package
   with an old signature is no longer listed. `pnpm check` names the plugins.
3. Put the new `primary` into the `publish` environment, remove
   `PLUGIN_SIGNING_KEY_NAME` there, and merge.

```json
{ "primary": "<new>", "backup": "<new>", "retired": ["<old primary>", "<old backup>"] }
```

## Setting up the repository

These settings are not in the files, and the key is only as safe as they are.
Make them before the key goes in:

- **Branch `main`**: changes only by pull request, with one review and the check
  **Check** green; no force push, no deletion, no exception for administrators.
- **Environment `publish`**: only the branch `main` may use it. It has the secret
  `PLUGIN_SIGNING_KEY`; a secret of the repository would be open to every
  workflow. A required reviewer makes every release wait for a person.
- **Environment `github-pages`**: only the branch `main`.
- **Pages**: the source is **GitHub Actions**.
- **Actions**: the token of a workflow may only read by default, and a pull
  request of somebody new waits for approval.
- **Variable** `PUBLISH_PLUGINS` of the repository: `true`. Without it nothing is
  published, as in a fork. Set it last.
- **Security**: private vulnerability reporting is on; `SECURITY.md` points there.
