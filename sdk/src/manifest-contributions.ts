/** What a plugin that is not a model provider declares: `contributes`. */
import {
  englishText,
  ManifestError,
  object,
  parseFields,
  type LocalizedText,
  type PluginField,
} from "./manifest-fields";
import { schemaProblem } from "./tool-schema";

/**
 * `local`: only computes here. `read`: reads from outside and changes nothing.
 * `write`: sends, makes, changes, deletes or spends something.
 */
export type ToolEffect = "local" | "read" | "write";

export interface PluginToolDeclaration {
  /** `/^[a-z][a-z0-9_]{0,31}$/`, once in a plugin. */
  name: string;
  title: LocalizedText;
  /** For the model, in English. */
  description: string;
  effect: ToolEffect;
  /** Athena may use it on its own to look into something. Not for a `write`. */
  investigation?: true;
  /** JSON Schema of the input, an object. */
  inputSchema: Record<string, unknown>;
}

/** A service Athena itself connects to: the plugin holds no code. */
export interface SourceDeclaration {
  service: string;
  /** New content of a connected account is watched for what matters. */
  watches: boolean;
}

export interface ImChannelDeclaration {
  /** For plugins Phi publishes. Any other channel is named by its plugin's id. */
  id?: string;
  /** The hosts it connects to, with their subdomains. Shown, and reviewed. */
  hosts: string[];
  /** What a person fills in for each bot. The plugin is given the secrets. */
  fields: Record<string, PluginField>;
  pairing: { hint: LocalizedText; prefix?: "/start " | "/pair " };
  /** What to tell the person, by the code the plugin reports. */
  problems?: Record<string, LocalizedText>;
  appLink?: { label: LocalizedText; show: "before-pairing" | "always" };
  /** Ask for a name and a colour first, and let what `setup` returns be copied. */
  setup?: { hint: LocalizedText };
}

const TOOL_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const SERVICE = /^[a-z0-9][a-z0-9_]{0,63}$/;
const CHANNEL = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const MAX_SCHEMA_BYTES = 16 * 1024;

const only = (value: unknown) =>
  Array.isArray(value) && value.length === 1 ? object(value[0]) : undefined;

export function parseTools(contributes: Record<string, unknown>): {
  toolSummary: string;
  tools: PluginToolDeclaration[];
} {
  const refuse = (what: string): never => {
    throw new ManifestError("invalid_tool", what);
  };
  const { toolSummary, tools } = contributes;
  if (
    typeof toolSummary !== "string" ||
    !toolSummary.trim() ||
    toolSummary.length > 200 ||
    /[\p{Cc}\u2028\u2029]/u.test(toolSummary)
  )
    return refuse("toolSummary must be one line of at most 200 characters");
  if (!Array.isArray(tools) || tools.length < 1 || tools.length > 32)
    return refuse("there must be 1 to 32 tools");
  const names = new Set<string>();
  return {
    toolSummary,
    tools: tools.map((raw): PluginToolDeclaration => {
      const tool = object(raw) ?? {};
      const { name, title, description, effect, investigation } = tool;
      if (typeof name !== "string" || !TOOL_NAME.test(name))
        return refuse(`invalid tool name ${String(name)}`);
      if (names.has(name)) return refuse(`tool ${name} is declared twice`);
      names.add(name);
      if (!englishText(title, 100)) return refuse(`tool ${name} needs a title in English`);
      if (typeof description !== "string" || !description.trim() || description.length > 1000)
        return refuse(`tool ${name} needs a description of at most 1000 characters`);
      if (effect !== "local" && effect !== "read" && effect !== "write")
        return refuse(`the effect of tool ${name} is local, read or write`);
      if (investigation !== undefined && investigation !== true)
        return refuse(`investigation of tool ${name} can only be true`);
      if (investigation && effect === "write")
        return refuse(`tool ${name} changes things: no investigation uses it`);
      const inputSchema = object(tool.inputSchema);
      if (
        inputSchema?.type !== "object" ||
        new TextEncoder().encode(JSON.stringify(inputSchema)).length > MAX_SCHEMA_BYTES
      )
        return refuse(
          `the inputSchema of tool ${name} must be a JSON Schema of type object, at most 16 KB`,
        );
      const problem = schemaProblem(inputSchema);
      if (problem) return refuse(`the inputSchema of tool ${name} ${problem}`);
      return {
        name,
        title,
        description,
        effect,
        ...(investigation && { investigation }),
        inputSchema,
      };
    }),
  };
}

export function parseSources(value: unknown, byPhi: boolean): [SourceDeclaration] {
  const source = only(value);
  if (!source) throw new ManifestError("invalid_contributes", "there must be one source");
  const { service, watches } = source;
  if (service === undefined)
    throw new ManifestError(
      "unsupported_contribution",
      "a source with its own code is not supported yet",
    );
  // With it, a plugin would stand for the accounts connected through Phi.
  if (!byPhi)
    throw new ManifestError("service_not_allowed", "only plugins Phi publishes name a service");
  if (
    typeof service !== "string" ||
    !SERVICE.test(service) ||
    (watches !== undefined && typeof watches !== "boolean")
  )
    throw new ManifestError("invalid_contributes", "invalid source");
  return [{ service, watches: watches === true }];
}

export function parseChannels(
  value: unknown,
  byPhi: boolean,
  warnings: string[],
  mode?: "install" | "load",
): [ImChannelDeclaration] {
  const channel = only(value);
  if (!channel) throw new ManifestError("invalid_contributes", "there must be one IM channel");
  const refuse = (what: string): never => {
    throw new ManifestError("invalid_channel", what);
  };
  const { id, hosts } = channel;
  // With it, a plugin would be given another one's bots and their tokens.
  if (id !== undefined && !byPhi)
    throw new ManifestError(
      "channel_id_not_allowed",
      "only plugins Phi publishes name their channel",
    );
  if (id !== undefined && (typeof id !== "string" || !CHANNEL.test(id)))
    return refuse("invalid channel id");
  if (
    !Array.isArray(hosts) ||
    hosts.length < 1 ||
    hosts.length > 16 ||
    !hosts.every((host) => typeof host === "string" && HOST.test(host))
  )
    return refuse("hosts must be 1 to 16 host names");
  const fields = parseFields(channel.fields, warnings, {
    mode,
    in: "form",
    english: true,
    handsOverSecrets: true,
  });
  if (!Object.values(fields).some(({ type }) => type === "secret"))
    return refuse("a bot needs at least one secret field");
  const pairing = object(channel.pairing);
  const prefix = pairing?.prefix;
  if (
    !pairing ||
    !englishText(pairing.hint, 500) ||
    (prefix !== undefined && prefix !== "/start " && prefix !== "/pair ")
  )
    return refuse('pairing needs a hint in English, and its prefix is "/start " or "/pair "');
  const problems = object(channel.problems);
  if (
    channel.problems !== undefined &&
    (!problems ||
      Object.keys(problems).length > 64 ||
      !Object.entries(problems).every(
        ([code, text]) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(code) && englishText(text, 500),
      ))
  )
    return refuse("problems must be texts in English by their codes");
  const appLink = object(channel.appLink);
  if (
    channel.appLink !== undefined &&
    (!appLink ||
      !englishText(appLink.label, 200) ||
      (appLink.show !== "before-pairing" && appLink.show !== "always"))
  )
    return refuse("invalid appLink");
  const setup = object(channel.setup);
  if (channel.setup !== undefined && (!setup || !englishText(setup.hint, 500)))
    return refuse("setup needs a hint in English");
  return [
    {
      ...(id !== undefined && { id }),
      hosts: hosts as string[],
      fields,
      pairing: { hint: pairing.hint, ...(prefix !== undefined && { prefix }) },
      ...(problems && {
        problems: problems as Record<string, LocalizedText>,
      }),
      ...(appLink && {
        appLink: {
          label: appLink.label as LocalizedText,
          show: appLink.show as "before-pairing" | "always",
        },
      }),
      ...(setup && { setup: { hint: setup.hint as LocalizedText } }),
    },
  ];
}
