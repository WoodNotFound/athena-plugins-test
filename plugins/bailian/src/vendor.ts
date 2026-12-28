import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";
import type { SpeechFailure } from "../../../shared/speech/failures";

export type Region = "cn-beijing" | "ap-southeast-1";

/**
 * The host of a workspace, and where it is. A key works only in its own region,
 * and only these two have all the models and take words:
 * https://help.aliyun.com/zh/model-studio/regions
 * The older addresses get no new features, and those for a trial no sockets.
 */
export function workspaceOf(address: unknown): { host: string; region: Region } | undefined {
  const url = typeof address === "string" ? URL.parse(address) : null;
  if (url?.protocol !== "https:") return undefined;
  const { host } = url;
  const region = /^(?!trial\.)[\w-]+\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.exec(
    host,
  )?.[1];
  return region ? { host, region: region as Region } : undefined;
}

/**
 * The vendor's codes where the status is not enough, or there is none:
 * https://help.aliyun.com/zh/model-studio/error-code
 */
export const FAILURES: Readonly<Record<string, SpeechFailure>> = {
  InvalidApiKey: "key_rejected",
  Arrearage: "quota",
  "AllocationQuota.FreeTierOnly": "quota",
  BudgetLimitExceeded: "quota",
  CommodityNotPurchased: "quota",
  PostpaidBillOverdue: "quota",
  PrepaidBillOverdue: "quota",
  // The key is good, but the model was not opened to it.
  AccessDenied: "refused",
  "AccessDenied.Unpurchased": "refused",
  "Model.AccessDenied": "refused",
  UNSUPPORTED_FORMAT: "unsupported",
};

/**
 * What a failed task says of itself. Only the code is kept: the sentence that
 * comes with it may repeat what was said.
 */
export function failed(
  code: unknown,
  codes: Readonly<Record<string, SpeechFailure>> = FAILURES,
): SpeechError {
  if (typeof code !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/i.test(code))
    return new SpeechError("refused");
  if (Object.hasOwn(codes, code)) return new SpeechError(codes[code]!, code);
  if (/^Throttling\b/.test(code)) return new SpeechError("quota", code);
  return new SpeechError(
    /^(Internal|ServiceUnavailable|RequestTimeOut|Model(Unavailable|ServiceFailed))/.test(code)
      ? "unreachable"
      : "refused",
    code,
  );
}

/** The person's languages in the vendor's names, of those that it knows. */
export const languageCodes = (
  languages: readonly string[],
  known: readonly string[],
  names: Readonly<Record<string, string>> = {},
): string[] => [
  ...new Set(
    languages
      .map((tag) => new Intl.Locale(tag).language)
      .filter((language) => known.includes(language))
      .map((language) => names[language] ?? language),
  ),
];
