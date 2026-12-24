/** The fields of a manifest: what a form shows, and what it saves. */
import { addressClass } from "./address-class";
import { MODEL_NEEDS, type ModelNeed } from "./model-needs";

export type LocalizedText = Record<string, string>;

/** The text in `language`, else its primary language, English, or any. */
export function localizedText(text: LocalizedText, language: string): string {
  for (const key of [language, language.split(/[-_]/)[0]!, "en"])
    if (Object.hasOwn(text, key)) return text[key]!;
  return Object.values(text)[0] ?? "";
}

export class ManifestError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
  }
}

/** The text alone, or with the name shown for it and the address it stands for. */
export type SelectOption = string | { value: string; label?: LocalizedText; origin?: string };

export type PluginField = {
  label?: Record<string, string>;
  description?: Record<string, string>;
} & (
  | { type: "text"; required?: boolean; sendTo?: string }
  | {
      type: "secret";
      required?: boolean;
      sendTo?: string;
      /** The plugin may read it with `account.secrets.get`. */
      givenToPlugin?: boolean;
    }
  | {
      type: "url";
      required?: boolean;
      sendTo?: string;
      /** What the form fills in while nothing is saved; saved like a typed value. */
      default?: string;
    }
  | { type: "select"; options: readonly SelectOption[]; required?: boolean }
  | { type: "switch"; required?: boolean }
  | { type: "number"; required?: boolean; min?: number; max?: number }
  | {
      type: "modelChoice";
      /** Only models that meet all of these are offered and can be saved. */
      needs?: readonly ModelNeed[];
      required?: boolean;
    }
  // The rest save nothing.
  | {
      type: "steps";
      items: LocalizedText[];
      link?: { label: LocalizedText; url: string };
      required?: undefined;
    }
  | { type: "copy"; text: string; required?: undefined }
  /** Runs what the plugin gave `settings.onAction` under this name. */
  | { type: "button"; action: string; required?: undefined }
  /** Runs its action when the page opens, and shows the answer. */
  | { type: "status"; action: string; required?: undefined }
  /** Where Athena's own list goes; without one it is first. */
  | { type: "list"; of: "accounts" | "bots"; required?: undefined }
);

/** Whether a form fills the field in, rather than only showing it. */
export function savesValue(field: PluginField): boolean {
  return SAVING_TYPES.has(field.type);
}

/** A select's options, whichever way the manifest writes them. */
export function selectOptions(
  field: PluginField,
): Array<{ value: string; label?: LocalizedText; origin?: string }> {
  if (field.type !== "select") return [];
  return field.options.map((option) => (typeof option === "string" ? { value: option } : option));
}

/** The origin a field's current value stands for: a url's, or the chosen option's. */
export function fieldOrigin(field: PluginField, value: unknown): string | undefined {
  const address =
    field.type === "url"
      ? value
      : selectOptions(field).find((option) => option.value === value)?.origin;
  if (typeof address !== "string" || !URL.canParse(address)) return undefined;
  const { protocol, origin } = new URL(address);
  return protocol === "https:" || protocol === "http:" ? origin : undefined;
}

/** Where a secret may be sent with these settings; none while they name no address. */
export function sendToOrigin(
  fields: Record<string, PluginField>,
  settings: Record<string, unknown>,
  key: string,
): string | undefined {
  const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
  if (field?.type !== "secret") throw new Error("undeclared_secret");
  const sendTo = field.sendTo;
  if (!sendTo) return undefined;
  if (sendTo.startsWith("https://")) return new URL(sendTo).origin;
  return Object.hasOwn(fields, sendTo) ? fieldOrigin(fields[sendTo]!, settings[sendTo]) : undefined;
}

const SAVING_TYPES: ReadonlySet<string> = new Set([
  "text",
  "url",
  "secret",
  "select",
  "switch",
  "number",
  "modelChoice",
]);
/** What a form a person fills in for each connection or bot may show too. */
const FORM_TYPES: ReadonlySet<string> = new Set([...SAVING_TYPES, "steps", "copy"]);
const SETTINGS_TYPES: ReadonlySet<string> = new Set([...FORM_TYPES, "button", "status", "list"]);
const KNOWN_PARTS: Record<string, readonly string[]> = {
  url: ["default"],
  steps: ["items", "link"],
  copy: ["text"],
  button: ["action"],
  status: ["action"],
  list: ["of"],
};
const ACTION = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function localeMap(value: unknown, maxLength = Infinity): value is Record<string, string> {
  const record = object(value);
  if (!record) return false;
  const values = Object.values(record);
  return (
    values.length <= 32 &&
    values.every((item) => typeof item === "string" && item.length <= maxLength)
  );
}

/** A text a person reads: in English at least, and in any other language. */
export function englishText(value: unknown, maxLength: number): value is LocalizedText {
  return localeMap(value, maxLength) && Object.hasOwn(value, "en") && value.en!.trim() !== "";
}

function checkShownField(name: string, field: Record<string, unknown>): void {
  const refuse = (what: string): never => {
    throw new ManifestError("invalid_field", `field ${name} ${what}`);
  };
  if (field.required !== undefined && !SAVING_TYPES.has(field.type as string))
    refuse("saves nothing, so it cannot be required");
  switch (field.type) {
    case "steps": {
      const { items, link } = field;
      if (
        !Array.isArray(items) ||
        items.length < 1 ||
        items.length > 10 ||
        !items.every((item) => englishText(item, 500))
      )
        refuse("must have 1 to 10 items, each with a text in English");
      if (link === undefined) return;
      const { label, url } = object(link) ?? {};
      if (
        !englishText(label, 200) ||
        typeof url !== "string" ||
        !URL.canParse(url) ||
        new URL(url).protocol !== "https:"
      )
        refuse("must have a link with a label in English and an https address");
      return;
    }
    case "copy":
      if (typeof field.text !== "string" || !field.text || field.text.length > 4000)
        refuse("must have a text of at most 4000 characters");
      return;
    case "button":
    case "status":
      if (typeof field.action !== "string" || !ACTION.test(field.action))
        refuse("must name an action");
      return;
    case "list":
      if (field.of !== "accounts" && field.of !== "bots")
        refuse("must be a list of accounts or of bots");
  }
}

/** An https address with nothing after the host. */
function httpsOrigin(value: unknown): URL | undefined {
  if (typeof value !== "string" || !value.startsWith("https://")) return undefined;
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.pathname === "/" && !url.search && !url.hash ? url : undefined;
}

function checkSelectOptions(name: string, options: unknown, warnings: string[]): void {
  if (!Array.isArray(options))
    throw new ManifestError("invalid_field", `select field ${name} must have options`);
  for (const raw of options) {
    if (typeof raw === "string") continue;
    const option = object(raw);
    if (!option || typeof option.value !== "string" || !option.value)
      throw new ManifestError(
        "invalid_field",
        `select field ${name} has an option without a value`,
      );
    if (option.label !== undefined && !localeMap(option.label, 200))
      throw new ManifestError(
        "invalid_field",
        `option ${option.value} of ${name} has an invalid label`,
      );
    if (option.origin !== undefined) {
      const origin = httpsOrigin(option.origin);
      if (!origin || origin.username || origin.password)
        throw new ManifestError(
          "invalid_field",
          `option ${option.value} of ${name} has an invalid origin`,
        );
    }
    for (const key of Object.keys(option))
      if (!["value", "label", "origin"].includes(key))
        warnings.push(`unknown option part ${name}.${key}`);
  }
}

/** The host's address check, as far as it goes without looking a name up. */
function acceptableAddress(value: unknown): boolean {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost") return true;
  try {
    return addressClass(host) === "private";
  } catch {
    return false;
  }
}

/** A select may decide where a key goes only if every choice names one address. */
function checkSecretSites(fields: Record<string, PluginField>): void {
  for (const [name, field] of Object.entries(fields)) {
    if (field.type !== "secret" || !field.sendTo) continue;
    const site = Object.hasOwn(fields, field.sendTo) ? fields[field.sendTo]! : undefined;
    if (site?.type !== "select") continue;
    const options = selectOptions(site);
    if (
      site.required !== true ||
      options.length === 0 ||
      options.some((option) => !option.origin) ||
      new Set(options.map(({ value }) => value)).size !== options.length
    )
      throw new ManifestError(
        "invalid_secret_send_to",
        `secret field ${name} needs ${field.sendTo} to be required, with a different value and an https origin on every option`,
      );
  }
}

export function parseFields(
  value: unknown,
  warnings: string[],
  options: {
    mode?: "install" | "load";
    /** The plugin's settings, or a form filled in for each connection or bot. */
    in: "settings" | "form";
    /** The list its settings may place. */
    list?: "accounts" | "bots";
    /** Labels and descriptions must have English. */
    english?: boolean;
    /** The plugin gets the secrets itself, so nothing says where they go. */
    handsOverSecrets?: boolean;
  },
): Record<string, PluginField> {
  const { mode } = options;
  const types = options.in === "settings" ? SETTINGS_TYPES : FORM_TYPES;
  const text = options.english ? englishText : localeMap;
  const record = object(value);
  if (!record) throw new ManifestError("invalid_fields", "fields must be an object");
  const fields: Record<string, PluginField> = {};
  for (const [name, raw] of Object.entries(record)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name) || name === "label")
      throw new ManifestError("invalid_field_name", `invalid field name ${name}`);
    let field = object(raw);
    if (!field || typeof field.type !== "string")
      throw new ManifestError("invalid_field", `field ${name} is invalid`);
    if (!types.has(field.type))
      throw new ManifestError(
        "unsupported_field_type",
        `field ${name} has unsupported type ${field.type}`,
      );
    if (field.required !== undefined && typeof field.required !== "boolean")
      throw new ManifestError("invalid_field", `field ${name} required must be a boolean`);
    if (field.type === "number") {
      const min = field.min;
      const max = field.max;
      for (const key of ["min", "max"] as const)
        if (
          field[key] !== undefined &&
          (typeof field[key] !== "number" || !Number.isFinite(field[key]))
        )
          throw new ManifestError("invalid_field", `field ${name}.${key} must be a finite number`);
      if (typeof min === "number" && typeof max === "number" && min > max)
        throw new ManifestError("invalid_field", `field ${name}.min must not exceed max`);
    }
    if (
      field.givenToPlugin !== undefined &&
      (field.type !== "secret" ||
        options.handsOverSecrets ||
        typeof field.givenToPlugin !== "boolean")
    )
      throw new ManifestError(
        "invalid_field",
        `field ${name}.givenToPlugin is a boolean of a secret that is not given anyway`,
      );
    if (field.type === "secret" && options.handsOverSecrets) {
      if (field.sendTo !== undefined)
        throw new ManifestError(
          "invalid_field",
          `secret field ${name} is given to the plugin and takes no sendTo`,
        );
    } else if (field.type === "secret") {
      if (typeof field.sendTo !== "string" || field.sendTo.length === 0)
        throw new ManifestError(
          "secret_send_to_required",
          `secret field ${name} must declare sendTo`,
        );
      if (field.sendTo.startsWith("https://")) {
        if (!httpsOrigin(field.sendTo))
          throw new ManifestError(
            "invalid_secret_send_to",
            `secret field ${name} has an invalid origin`,
          );
      } else if (!Object.hasOwn(record, field.sendTo)) {
        throw new ManifestError(
          "invalid_secret_send_to",
          `secret field ${name} must name a URL or select field at the same level`,
        );
      } else if (!["url", "select"].includes(object(record[field.sendTo])?.type as string)) {
        throw new ManifestError(
          "invalid_secret_send_to",
          `secret field ${name} must name a URL or select field`,
        );
      }
    }
    checkShownField(name, field);
    if (field.type === "list") {
      if (field.of !== options.list)
        throw new ManifestError(
          "invalid_field",
          `field ${name} is a list this kind of plugin does not have`,
        );
      if (Object.values(fields).some(({ type }) => type === "list"))
        throw new ManifestError("invalid_field", "only one list is shown");
    }
    if (field.type === "select") checkSelectOptions(name, field.options, warnings);
    if (
      field.type === "url" &&
      Object.hasOwn(field, "default") &&
      !acceptableAddress(field.default)
    ) {
      const message = `url field ${name} has a default that is not an https address or an http address of a private network`;
      // An installed plugin may have carried it from before it meant anything.
      if (mode !== "load") throw new ManifestError("invalid_field", message);
      warnings.push(message);
      const { default: _, ...rest } = field;
      field = rest;
    }
    if (
      field.needs !== undefined &&
      (!Array.isArray(field.needs) || !field.needs.every((need) => MODEL_NEEDS.includes(need)))
    )
      throw new ManifestError(
        "invalid_field",
        `field ${name} asks for something a model cannot be checked for`,
      );
    if (field.label !== undefined && !text(field.label, 200))
      throw new ManifestError("invalid_field", `field ${name} has an invalid label`);
    if (field.description !== undefined && !text(field.description, 500))
      throw new ManifestError("invalid_field", `field ${name} has an invalid description`);
    const known = new Set([
      "label",
      "description",
      "type",
      ...(SAVING_TYPES.has(field.type as string)
        ? ["required", "sendTo", "givenToPlugin", "options", "needs", "min", "max"]
        : []),
      ...(KNOWN_PARTS[field.type as string] ?? []),
    ]);
    for (const key of Object.keys(field))
      if (!known.has(key)) warnings.push(`unknown field option ${name}.${key}`);
    fields[name] = field as PluginField;
  }
  checkSecretSites(fields);
  // An installed plugin may have carried it from before it was refused.
  if (mode !== "load")
    for (const [name, field] of Object.entries(fields))
      if (field.type === "select" && field.required && !field.options.length)
        throw new ManifestError(
          "invalid_field",
          `select field ${name} is required and has nothing to choose`,
        );
  return fields;
}
