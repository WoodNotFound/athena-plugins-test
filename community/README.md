# Community plugins

A plugin by somebody else than us goes to `community/<author>/<name>/`, where
`<author>` is your GitHub user name in lower case. It has the same files as one in
`plugins/`, the id `community.<author>.<name>`, and is checked, packed and signed
in the same way.

Athena does not show community plugins yet. That starts when the review below
and the blocking of a version have been tried out. Pull requests are welcome
before that.

- We take the source, in a pull request. We take no built packages and no links to
  another repository: the reviewer has to see all the code.
- Change only files in your own folder. A change of `shared/`, `sdk/` or `tools/`
  is a pull request of its own.
- You may use `sdk/` and `shared/`. Say in the pull request why you need a new
  dependency.
- Every change is a pull request with a higher version, and is reviewed again.
- Give it a name and an icon that nobody takes for one of ours or for the
  service's own.

## What the review looks at

1. It sends requests only to the addresses its introduction names, and a key only
   to the service it belongs to.
2. It does not read the person's files, conversations or other plugins' data. If
   it has to, the introduction says so.
3. No code is made unreadable, downloaded and then run, or changes itself.
4. Every new dependency is needed and comes from where it says.
5. The introduction says what it costs and where the data goes.
6. Large files are in `assets.json`, with where they come from. A plugin with a
   program in it is reviewed by two people.

Athena marks a community plugin with its author's name, and the person decides on
each update.
