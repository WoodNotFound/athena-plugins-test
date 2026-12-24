export const REDACTED = "[REDACTED]";

/** Names whose value is a secret whatever it looks like. */
export const SECRET_KEYS =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey)$/i;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
export const MAX_DEPTH = 64;

export function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** `secretKeys` are the names whose value goes; the host has some of its own. */
export function maskSecrets(value: unknown, secretKeys: RegExp = SECRET_KEYS, depth = 0): unknown {
  if (typeof value === "string") {
    return value.replace(BEARER, `Bearer ${REDACTED}`).replace(JWT, REDACTED);
  }
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskSecrets(item, secretKeys, depth + 1));
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = secretKeys.test(key) ? REDACTED : maskSecrets(item, secretKeys, depth + 1);
  }
  return out;
}

/** A parameter of an address whose value is a secret, whatever it looks like. */
const SECRET_PARAMETER = /key|token|secret|pass|auth|sig|cred|code/i;
/** Letters and digits mixed, as in a key and not in a word. */
const CODE = /(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{8,}/;
/** `%2Fteam%2Fbilling`: where on its site a link to help leads. */
function isPath(value: string): boolean {
  try {
    const path = decodeURIComponent(value);
    return path.startsWith("/") && !CODE.test(path);
  } catch {
    return false;
  }
}

/** So many characters of a key in a row count as part of it. */
const TELLTALE = 4;
/** What vendors put in place of a key's middle. */
const MASK = /[*＊•●…]+|\.{2,}|x{2,}|#{2,}|_{2,}|-{2,}|<\d+>|[<‹[](?:redacted|hidden)[>›\]]/i;
/** Where a key can stand: Chinese text has no spaces around it. */
const WORD = /[\x21-\x7e＊•●…‹›]+/g;

function showsKey(word: string, key: string): boolean {
  // Public key-format prefixes are not secret material. A complete key is.
  if (word.includes(key)) return true;
  const secret = key.replace(/^(?:sk-proj-|sk-|gsk_)(?=.{8,}$)/, "");
  const run = Math.min(TELLTALE, secret.length);
  for (let at = 0; at + run <= secret.length; at++)
    if (word.includes(secret.slice(at, at + run))) return true;
  if (/^[1-5]xx$/.test(word)) return false;
  const parts = word.split(MASK).map((part) => part.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""));
  if (parts.length < 2 || !parts.some(Boolean)) return false;
  // A vendor may put the masked key inside a label such as key=***abc.
  if (parts.some((part) => part.length >= 2 && secret.includes(part))) return true;
  // A mask between two visible fragments must hide at least one character.
  let offset = 0;
  for (const part of parts) {
    if (!part) continue;
    const at = key.indexOf(part, offset);
    if (at < 0) return false;
    offset = at + part.length + 1;
  }
  return true;
}

/**
 * A vendor's words without keys, for every place that shows or hands on such
 * words. With the `keys` that were sent, every word with a part of one goes as a
 * whole, because a vendor may repeat it masked, or inside something longer.
 * Without them, as in a plugin that is not given its key, what has the form of a
 * key goes. The time grows with the square of the text: bound it first.
 */
export function withoutKeys(text: string, keys?: readonly string[]): string {
  if (keys) {
    const parts = keys.flatMap((key) => key.toLowerCase().split(/\s+/)).filter(Boolean);
    return text.replace(WORD, (word) =>
      parts.some((key) => showsKey(word.toLowerCase(), key)) ? "***" : word,
    );
  }
  return String(
    maskSecrets(
      text
        .replace(
          /(?<![\w-])[\w-]*(?:key|token|secret|password|authorization)(?:\s+(?:provided|not valid|invalid|incorrect))?[\s"'\\]*[:=]\s*(?:(?:Basic|Bearer|Token)\s+)?(?:\\"(?:(?!\\")[^\r\n])*(?:\\"|$)|"(?:\\.|[^"\\\r\n])*(?:"|\\?$)|'(?:\\.|[^'\\\r\n])*(?:'|\\?$)|[^\s"',;{}]+)/gi,
          REDACTED,
        )
        .replace(/(?<![\w-])(?:Basic|Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, REDACTED)
        .replace(/(?<![\w-])(?:gsk_|hf_|xai-|sk-|pk-)[A-Za-z0-9_-]{8,}/gi, REDACTED)
        .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
        .replace(
          /([?&]([A-Za-z0-9_-]+)=)([^\s&#]+)/g,
          (all, start: string, name: string, value: string) =>
            SECRET_PARAMETER.test(name) || !isPath(value) ? start + REDACTED : all,
        )
        // Not the numbers a vendor gives requests and answers, which its support
        // asks for.
        .replace(
          /(?<![A-Za-z0-9])(?<!(?<![A-Za-z0-9])(?:req|call|resp|rs|msg|chatcmpl)[_-])[A-Za-z0-9]{24,}/g,
          (value) => (/[A-Za-z]/.test(value) && /\d/.test(value) ? REDACTED : value),
        ),
    ),
  );
}
