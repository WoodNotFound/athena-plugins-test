/** Our keys, the list as people get it, and which list may follow it. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  checkPackage,
  MAX_INDEX_BYTES,
  openIndex,
  type KeyName,
  type PublicKeys,
} from "@phi-ai/athena-plugin-sdk/package-format";
import { parseStoreIndex, type StoreIndex } from "@phi-ai/athena-plugin-sdk/store-index";
import { listUrl, type Repository } from "./names.mts";

export interface OurKeys {
  current: PublicKeys;
  /** Of before both keys were replaced. An Athena of today has none of them. */
  retired: readonly string[];
}

export async function readKeys(root: string): Promise<OurKeys> {
  const {
    primary,
    backup,
    retired = [],
  } = JSON.parse(await readFile(path.join(root, "keys.json"), "utf8")) as PublicKeys & {
    retired?: string[];
  };
  if (!primary || !backup) throw new Error("keys.json needs both public keys; see SECURITY.md");
  return { current: { primary, backup }, retired };
}

/** Whether a published package is ours, and whether Athena still takes it. */
export function whoSigned(
  bytes: Uint8Array,
  { current, retired }: OurKeys,
): "current" | "retired" | undefined {
  const by = (keys: PublicKeys) => checkPackage(bytes, keys).state === "signed";
  if (by(current)) return "current";
  return retired.some((key) => by({ primary: key, backup: key })) ? "retired" : undefined;
}

/**
 * The signed list as text, or undefined when there has never been one. Any
 * other answer throws: a list that cannot be read is not a missing one. What
 * comes back may be ten minutes old, however it is asked for.
 */
export async function onlineList(
  repository: Repository,
  ask: typeof fetch = fetch,
): Promise<string | undefined> {
  const response = await ask(listUrl(repository));
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`the published list answered ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_INDEX_BYTES) throw new Error("the published list is over 5 MB");
  return text;
}

export function openList(envelope: string, keys: PublicKeys): { key: KeyName; index: StoreIndex } {
  const { key, index } = openIndex(envelope, keys);
  return { key, index: parseStoreIndex(index) };
}

/** Throws when an Athena that has the list `online` would refuse `next`. */
export function mayReplace(
  online: string | undefined,
  next: string,
  { current, retired }: OurKeys,
): void {
  const { key, index } = openList(next, current);
  if (online === undefined || online === next) return;
  let before: ReturnType<typeof openList>;
  try {
    before = openList(online, current);
  } catch (error) {
    const isOurs = retired.some((old) => {
      try {
        return openList(online, { primary: old, backup: old });
      } catch {
        return false;
      }
    });
    // Whoever has the lost key may have published anything. Athena counts anew
    // from the first list of the backup key.
    if (isOurs || key === "backup") return;
    throw error;
  }
  if (before.key !== key) {
    if (key === "backup") return;
    throw new Error("the backup key is in use; primary is no longer accepted");
  }
  if (index.serial <= before.index.serial)
    throw new Error(
      `list ${index.serial} is not newer than list ${before.index.serial}, which is published`,
    );
}
