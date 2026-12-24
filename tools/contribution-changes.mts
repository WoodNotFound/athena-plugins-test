import {
  pluginBinding,
  pluginKind,
  secretsGivenToPlugin,
  type PluginManifest,
  type PluginToolDeclaration,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";

/**
 * Why going from `before` to `after` needs a major version, for what a plugin
 * does and where it connects; its fields are compared like any other's. An
 * update that is not a major one is installed without asking the person who
 * allowed the earlier one.
 *
 * Throws for what no version may change: then it is another plugin.
 */
export function contributionChanges(before: PluginManifest, after: PluginManifest): string[] {
  if (pluginKind(before) !== pluginKind(after))
    throw new Error("the kind of a plugin never changes");
  if (pluginBinding(before) !== pluginBinding(after))
    throw new Error(`the service or channel of a plugin never changes: ${pluginBinding(before)}`);
  return [
    ...toolChanges(before.contributes.tools, after.contributes.tools),
    ...hostChanges(before, after),
    ...keyChanges(before, after),
  ];
}

function toolChanges(
  before: readonly PluginToolDeclaration[] = [],
  after: readonly PluginToolDeclaration[] = [],
): string[] {
  const changes = before
    .filter(({ name }) => !after.some((tool) => tool.name === name))
    .map(({ name }) => `tool ${name} is gone`);
  for (const tool of after) {
    const old = before.find(({ name }) => name === tool.name);
    if (tool.effect === "write" && old?.effect !== "write")
      changes.push(`tool ${tool.name} ${old ? "now" : "is new and"} changes things`);
    if (tool.investigation && !old?.investigation)
      changes.push(`tool ${tool.name} may now be used in investigations`);
    if (!old) continue;
    const known = requiredInputs(old);
    for (const input of requiredInputs(tool))
      if (!known.includes(input)) changes.push(`tool ${tool.name} now needs ${input}`);
  }
  return changes;
}

const requiredInputs = ({ inputSchema }: PluginToolDeclaration): unknown[] =>
  Array.isArray(inputSchema.required) ? inputSchema.required : [];

function keyChanges(before: PluginManifest, after: PluginManifest): string[] {
  const known = secretsGivenToPlugin(before).map(({ name }) => name);
  return secretsGivenToPlugin(after)
    .filter(({ name }) => !known.includes(name))
    .map(({ name }) => `the plugin is now given the key ${name}`);
}

function hostChanges(before: PluginManifest, after: PluginManifest): string[] {
  const known = before.contributes.imChannels?.[0].hosts ?? [];
  return (after.contributes.imChannels?.[0].hosts ?? [])
    .filter((host) => !known.includes(host))
    .map((host) => `the channel now connects to ${host}`);
}
