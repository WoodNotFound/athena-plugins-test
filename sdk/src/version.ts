import { PLUGIN_API_VERSION } from "./athena-plugin";

const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export const isVersion = (value: unknown): value is string =>
  typeof value === "string" && VERSION.test(value);

/** Below zero when `left` is the older one, by the rules of semver. */
export function compareVersions(left: string, right: string): number {
  const [a, b] = [left, right].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error(`not a version: ${version}`);
    return { numbers: match.slice(1, 4).map(Number), pre: match[4] };
  }) as [Parsed, Parsed];
  for (let at = 0; at < 3; at++)
    if (a.numbers[at] !== b.numbers[at]) return a.numbers[at]! - b.numbers[at]!;
  // 1.0.0-beta comes before 1.0.0.
  if (a.pre === undefined || b.pre === undefined)
    return Number(a.pre === undefined) - Number(b.pre === undefined);
  return comparePre(a.pre.split("."), b.pre.split("."));
}

interface Parsed {
  numbers: number[];
  pre?: string;
}

function comparePre(a: string[], b: string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const [x, y] = [a[at]!, b[at]!];
    if (x === y) continue;
    const [isX, isY] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (isX && isY) return Number(x) - Number(y);
    // A number comes before a word.
    if (isX !== isY) return isX ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/** Whether going from one version to the other may change what is stored. */
export const isMajorChange = (from: string, to: string): boolean =>
  from.split(".")[0] !== to.split(".")[0];

/** Compare stable API versions with ordinary semver comparator sets. */
export function compatibleApi(range: string, apiVersion: string = PLUGIN_API_VERSION): boolean {
  if (range.length > 64) return false;
  const version = apiVersion.split(".").map(Number);
  const compare = (left: number[], right: number[]) => {
    for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
    return 0;
  };
  const accepts = (token: string) => {
    const match = /^(<=|>=|<|>|=|~|\^)?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(
      token,
    );
    if (!match) return false;
    const [, operator = "", ...parts] = match;
    const specified = parts.findIndex((part) => part === undefined || !/^\d+$/.test(part));
    const count = specified < 0 ? 3 : specified;
    if (count === 0) return operator === "" || operator === "=";
    const lower = Array.from({ length: 3 }, (_, i) => (i < count ? Number(parts[i]) : 0));
    const upper = [...lower];
    const boundary =
      operator === "^"
        ? lower[0]
          ? 0
          : lower[1]
            ? 1
            : Math.min(count - 1, 2)
        : operator === "~"
          ? Math.min(count - 1, 1)
          : count - 1;
    upper[boundary]! += 1;
    for (let i = boundary + 1; i < 3; i++) upper[i] = 0;
    const cmp = compare(version, lower);
    switch (operator) {
      case ">=":
        return cmp >= 0;
      case ">":
        return count === 3 ? cmp > 0 : compare(version, upper) >= 0;
      case "<":
        return cmp < 0;
      case "<=":
        return count === 3 ? cmp <= 0 : compare(version, upper) < 0;
      case "~":
      case "^":
        return cmp >= 0 && compare(version, upper) < 0;
      default:
        return count === 3 ? cmp === 0 : cmp >= 0 && compare(version, upper) < 0;
    }
  };
  return range.split("||").some((part) => {
    const tokens = part
      .trim()
      .replace(/([<>=~^]+) +/g, "$1")
      .replace(/(\S+) +- +(\S+)/g, ">=$1 <=$2")
      .split(/\s+/);
    return tokens.length > 0 && tokens.every(accepts);
  });
}
