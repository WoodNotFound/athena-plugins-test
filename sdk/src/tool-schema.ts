/** What a tool's inputSchema must be, so that Athena and a model can use it. */
import { object } from "./manifest-fields";

const TYPES: ReadonlySet<unknown> = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);
/** Keywords that hold a schema, a list of them, or schemas by name. */
const ONE = [
  "additionalItems",
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
];
const LISTS = ["allOf", "anyOf", "items", "oneOf", "prefixItems"];
const BY_NAME = [
  "$defs",
  "definitions",
  "dependencies",
  "dependentSchemas",
  "patternProperties",
  "properties",
];
const NAMED = ["$defs", "definitions", "patternProperties", "properties"];
const REFS = ["$ref", "$dynamicRef", "$recursiveRef"];
/** Keywords whose schemas are for the same value, not for a part of it. */
const SAME_VALUE = ["$ref", "$recursiveRef", "else", "if", "not", "then"];
const SAME_VALUE_LISTS = ["allOf", "anyOf", "oneOf"];
/** Services of models refuse a whole request for one of these at the top. */
const NOT_AT_THE_TOP = ["allOf", "anyOf", "enum", "not", "oneOf"];
const MAX_DEPTH = 32;

/** Why nothing could be checked against this schema; nothing when it can. */
export function schemaProblem(schema: Record<string, unknown>): string | undefined {
  const refused = NOT_AT_THE_TOP.find((key) => Object.hasOwn(schema, key));
  if (refused) return `cannot have ${refused} at its top level`;
  const refs: string[] = [];
  const anchors = new Map<string, unknown>();
  const seen: Record<string, unknown>[] = [];
  /** With one, a reference may start from somewhere else than the top. */
  let hasId = false;

  const problemOf = (value: unknown, depth: number): string | undefined => {
    if (typeof value === "boolean") return undefined;
    const one = object(value);
    if (!one) return "holds something that is not a schema";
    if (depth > MAX_DEPTH) return "is too deep";
    seen.push(one);
    const { type, pattern } = one;
    const types = Array.isArray(type) ? type : [type];
    if (type !== undefined && !(types.length && types.every((name) => TYPES.has(name))))
      return `has the unknown type ${JSON.stringify(type)}`;
    const malformed = malformedKeyword(one);
    if (malformed) return `has a ${malformed} of the wrong form`;
    const patterns = [
      ...(pattern === undefined ? [] : [pattern]),
      ...Object.keys(object(one.patternProperties) ?? {}),
    ];
    const broken = patterns.find((text) => !isPattern(text));
    if (broken !== undefined) return `has the invalid pattern ${JSON.stringify(broken)}`;
    for (const key of REFS) if (typeof one[key] === "string") refs.push(one[key]);
    for (const key of ["$anchor", "$dynamicAnchor"])
      if (typeof one[key] === "string") anchors.set(one[key], one);
    if (depth && one.$id !== undefined) hasId = true;
    const within = [
      ...ONE.map((key) => one[key]).filter((item) => !Array.isArray(item)),
      ...LISTS.map((key) => one[key])
        .filter((item) => Array.isArray(item))
        .flat(),
      ...BY_NAME.flatMap((key) => Object.values(object(one[key]) ?? {}))
        // `dependencies` may name properties instead.
        .filter((item) => !Array.isArray(item)),
    ];
    for (const item of within) {
      const problem = item !== undefined && problemOf(item, depth + 1);
      if (problem) return problem;
    }
    return undefined;
  };
  const problem = problemOf(schema, 0);
  if (problem) return problem;
  const outside = refs.find((ref) => !ref.startsWith("#"));
  if (outside !== undefined) return "refers to something outside";
  if (hasId) return undefined;
  const leadsTo = (ref: string) => anchors.get(ref.slice(1)) ?? at(schema, ref);
  const lost = refs.find((ref) => leadsTo(ref) === undefined);
  if (lost !== undefined) return `refers to ${lost}, which is not there`;
  /** What has to be checked of the same value before `one` is. */
  const ends = new Map<unknown, boolean>();
  const endless = (one: unknown): boolean => {
    const schemaHere = object(one);
    if (!schemaHere) return false;
    const known = ends.get(one);
    if (known !== undefined) return !known;
    ends.set(one, false);
    const next = [
      ...SAME_VALUE.map((key) => schemaHere[key]),
      ...SAME_VALUE_LISTS.flatMap((key) => schemaHere[key] ?? []),
      ...["dependencies", "dependentSchemas"].flatMap((key) =>
        // The first may name properties instead.
        Object.values(object(schemaHere[key]) ?? {}).map(object),
      ),
    ];
    if (next.some((item) => endless(typeof item === "string" ? leadsTo(item) : item))) return true;
    ends.set(one, true);
    return false;
  };
  return seen.some(endless) ? "refers to itself without an end" : undefined;
}

/** A keyword that would throw, or check nothing, for what it holds. */
function malformedKeyword(one: Record<string, unknown>): string | undefined {
  const isText = (value: unknown) => typeof value === "string";
  const wrong = (keys: string[], fits: (value: unknown) => boolean) =>
    keys.find((key) => one[key] !== undefined && !fits(one[key]));
  return (
    wrong(REFS, isText) ??
    wrong(["enum", ...SAME_VALUE_LISTS], (value) => Array.isArray(value) && value.length > 0) ??
    wrong(["required"], (value) => Array.isArray(value) && value.every(isText)) ??
    wrong(NAMED, (value) => object(value) !== undefined)
  );
}

function isPattern(text: unknown): boolean {
  if (typeof text !== "string") return false;
  try {
    return Boolean(new RegExp(text, "u"));
  } catch {
    return false;
  }
}

/** The schema at `#/$defs/name`. */
function at(schema: unknown, ref: string): unknown {
  let path: string;
  try {
    path = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined;
  }
  if (path === "") return schema;
  if (!path.startsWith("/")) return undefined;
  let found = schema;
  for (const part of path.slice(1).split("/")) {
    const name = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (found === null || typeof found !== "object" || !Object.hasOwn(found, name))
      return undefined;
    found = (found as Record<string, unknown>)[name];
  }
  return typeof found === "boolean" ? found : object(found);
}
