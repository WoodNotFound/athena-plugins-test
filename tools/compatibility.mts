import {
  providersOf,
  selectOptions,
  type PluginField,
  type PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { contributionChanges } from "./contribution-changes.mts";

type Fields = Record<string, PluginField>;

/**
 * Why going from `before` to `after` needs a major version. Empty when it does
 * not. A person's settings and keys are saved by the names of the fields, and an
 * update that is not a major one is installed without asking them.
 *
 * Throws for what no version may change.
 */
export function breakingChanges(before: PluginManifest, after: PluginManifest): string[] {
  const changes = [
    ...contributionChanges(before, after),
    ...fieldChanges(before.settings, after.settings, ""),
    ...fieldChanges(
      before.contributes.imChannels?.[0].fields,
      after.contributes.imChannels?.[0].fields,
      "bot.",
    ),
  ];
  if (after.contributes.sources?.[0].watches && !before.contributes.sources?.[0].watches)
    changes.push("the accounts are now watched");
  for (const provider of providersOf(before)) {
    const next = providersOf(after).find(({ id }) => id === provider.id);
    if (!next) {
      changes.push(`provider ${provider.id} is gone`);
      continue;
    }
    // Who chose one of its models for this would be left without an answer.
    for (const ability of provider.supports)
      if (!next.supports.includes(ability))
        changes.push(`provider ${provider.id} no longer does ${ability}`);
    if (!provider.instances !== !next.instances)
      changes.push(
        `provider ${provider.id} ${next.instances ? "now needs" : "no longer has"} connections`,
      );
    else
      changes.push(
        ...fieldChanges(provider.instances?.fields, next.instances?.fields, `${provider.id}.`),
      );
  }
  return changes;
}

function fieldChanges(before: Fields = {}, after: Fields = {}, prefix: string): string[] {
  const changes: string[] = [];
  for (const [key, field] of Object.entries(after)) {
    const old = Object.hasOwn(before, key) ? before[key] : undefined;
    if (field.required && !old?.required)
      changes.push(`field ${prefix}${key} is ${old ? "now" : "new and"} required`);
  }
  for (const [key, field] of Object.entries(before)) {
    const name = `field ${prefix}${key}`;
    const next = Object.hasOwn(after, key) ? after[key]! : undefined;
    if (!next) changes.push(`${name} is gone`);
    else if (next.type !== field.type)
      changes.push(`${name} is a ${next.type}, not a ${field.type}`);
    else changes.push(...addressChanges(name, field, next), ...savedChanges(name, field, next));
  }
  return changes;
}

/** What was saved may not be right any more. */
function savedChanges(name: string, before: PluginField, after: PluginField): string[] {
  if (before.type === "number" && after.type === "number") {
    const narrower =
      (after.min ?? -Infinity) > (before.min ?? -Infinity) ||
      (after.max ?? Infinity) < (before.max ?? Infinity);
    return narrower ? [`${name} takes fewer numbers`] : [];
  }
  if (before.type === "modelChoice" && after.type === "modelChoice")
    return (after.needs ?? [])
      .filter((need) => !before.needs?.includes(need))
      .map((need) => `${name} now needs a model with ${need}`);
  return [];
}

/** Where a key goes, or an address the person never typed. */
function addressChanges(name: string, before: PluginField, after: PluginField): string[] {
  const changes: string[] = [];
  if (sendTo(before) !== sendTo(after))
    changes.push(`${name} is sent to ${sendTo(after)}, not ${sendTo(before)}`);
  if (before.type === "url" && after.type === "url")
    if (before.default !== after.default && before.default !== undefined)
      changes.push(`${name} has another default address`);
  const options = selectOptions(after);
  for (const { value, origin } of selectOptions(before)) {
    const next = options.find((option) => option.value === value);
    if (!next) changes.push(`${name} has lost its option ${value}`);
    else if (next.origin !== origin) changes.push(`option ${value} of ${name} has another address`);
  }
  return changes;
}

const sendTo = (field: PluginField): string | undefined =>
  "sendTo" in field ? field.sendTo : undefined;
