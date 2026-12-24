import type { ProviderModel, ProviderAbility, RequestKind } from "../model-provider";
import type { ImageApi } from "./types";

const IMAGE_KINDS: Record<ImageApi, RequestKind> = {
  images: "images",
  chat: "chat",
  "responses-tool": "responses",
  native: "image",
};

export function canServeImage(
  provider: { supports: readonly ProviderAbility[] },
  model?: ProviderModel,
): boolean {
  if (!Object.values(IMAGE_KINDS).some((kind) => provider.supports.includes(kind))) return false;
  if (!model) return true;
  const apis: unknown = model.capabilities.imageApis;
  // Plugin catalogs are untrusted: a malformed list makes the model ineligible.
  if (!Array.isArray(apis) || !apis.length || !apis.every((api) => Object.hasOwn(IMAGE_KINDS, api)))
    return false;
  return (
    (!apis.includes("native") || apis.length === 1) &&
    apis.every((api: ImageApi) => provider.supports.includes(IMAGE_KINDS[api]))
  );
}
