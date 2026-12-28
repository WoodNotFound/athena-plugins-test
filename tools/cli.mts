#!/usr/bin/env node
/**
 * The command `athena-plugin`. Each part is loaded when it is asked for, so
 * `sign` and `publish` run without the bundler.
 */
type Command = { main(argv: string[]): Promise<void> };

const COMMANDS: Record<string, () => Promise<Command>> = {
  check: () => import("./check.mts"),
  package: () => import("./pack.mts"),
  release: () => import("./release.mts"),
  sign: () => import("./sign.mts"),
  publish: () => import("./publish.mts"),
};

const [name = "", ...argv] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, name)) {
  console.error(
    `Usage: athena-plugin <${Object.keys(COMMANDS).join("|")}> … [--root <repository>]`,
  );
  process.exit(2);
}
const { main } = await COMMANDS[name]!();
await main(argv);
