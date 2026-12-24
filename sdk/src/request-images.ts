/**
 * Pictures in a model request, for a model that cannot see them. Athena and its
 * plugins both decide by what is here, so a picture is refused or replaced by
 * the same rule.
 */

/** What the model reads where a picture was. */
export const IMAGE_NOTE = "[An image was not sent to the model.]";

/** Set to "1" on the response of a request whose pictures were replaced. */
export const IMAGES_REPLACED_HEADER = "athena-images-replaced";

/**
 * How a user message with a tool's pictures begins. Without one of these, or
 * the words of `NOT_THE_USER`, the picture counts as the person's, because
 * nothing else in a request tells the two apart.
 */
export const TOOL_IMAGE_LABEL = "The image returned by tool call";
export const TOOL_IMAGES_LABEL = "The images returned by tool call";
const LABELS = [TOOL_IMAGE_LABEL, TOOL_IMAGES_LABEL];
/** A user message that begins with a note about itself. */
const NOT_THE_USER = /^\[note [^\]\n]{0,100}not the user's words\]/;

type Item = Record<string, unknown>;

const isObject = (value: unknown): value is Item =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A picture's own part, in Responses or Chat Completions. */
export const isImagePart = (value: unknown): boolean =>
  isObject(value) && (value.type === "input_image" || value.type === "image_url");

/** Whether an item, a part or a list of them holds a picture. */
export function holdsImage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsImage);
  if (!isObject(value)) return false;
  return (
    isImagePart(value) ||
    holdsImage(value.content) ||
    (value.type === "function_call_output" && holdsImage(value.output))
  );
}

/**
 * What the person said last: the indexes of its items in a Responses `input`
 * or in Chat Completions `messages`.
 *
 * One message may come as several, each with one part, so those count together.
 * A message of several parts is whole, so a separate text sent right after one
 * replaces it, and a picture in it becomes an old one.
 */
export function lastSaid(items: readonly unknown[]): Set<number> {
  let last: number[] = [];
  let goesOn = false;
  for (const [index, item] of items.entries()) {
    const from = sender(item);
    if (from === "nobody") continue;
    if (from === "model") {
      goesOn = false;
      continue;
    }
    if (!goesOn || isWhole(items[last.at(-1)!])) last = [];
    last.push(index);
    goesOn = true;
  }
  return new Set(last);
}

/** "nobody" for what stands between a person's messages without ending them. */
function sender(item: unknown): "person" | "model" | "nobody" {
  if (typeof item === "string") return "person";
  if (!isObject(item)) return "model";
  // Content that stands alone, without its message.
  if (String(item.type).startsWith("input_")) return "person";
  if (item.type !== undefined && item.type !== "message") return "model";
  if (item.role === "system" || item.role === "developer") return "nobody";
  if (item.role !== "user") return "model";
  return holdsToolImages(item) ? "nobody" : "person";
}

function holdsToolImages({ content }: Item): boolean {
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  const text = isObject(first) ? first.text : undefined;
  return (
    typeof text === "string" &&
    (LABELS.some((label) => text.startsWith(label)) || NOT_THE_USER.test(text))
  );
}

const isWhole = (item: unknown) =>
  isObject(item) && Array.isArray(item.content) && item.content.filter(isObject).length > 1;
