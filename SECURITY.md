# Security

## Reporting a problem

Use **Report a vulnerability** on the
[Security tab](../../security) of this
repository. Do not open an issue or a pull request for it, and never send a real
API key.

Tell us the plugin and its version, what happens, and how to repeat it.

## What we can do

A plugin runs inside Athena and can do what Athena can do. When a published
version is harmful, we name it in `blocked.json`. Athena reads the list once a
day and when it starts, and stops a version that is blocked.

## What the signature says

Every package and the list are signed with Ed25519. A right signature says that
we published this package and that nobody changed it. It does not say that the
code has no faults; that is what the review is for.

The public keys are in `keys.json` and in Athena. The private `primary` key is
only in the `publish` environment of this repository, and the `backup` key is
not on GitHub at all. How they are used, and what happens when one is lost, is in
[docs/publishing.md](docs/publishing.md).
