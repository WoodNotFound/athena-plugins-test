import { twoSiteTests } from "../../../test-support/two-site-provider";
import { createMiniMaxProvider } from "./provider";
twoSiteTests({
  name: "MiniMax",
  create: createMiniMaxProvider,
  origins: { cn: "https://api.minimax.cn", intl: "https://api.minimax.io" },
  catalogs: { cn: "minimax-cn", intl: "minimax" },
  basePath: "/anthropic/v1",
  probePath: "/v1/models",
  probeMethod: "GET",
  probeSuccess: 200,
  toolChoice: "auto",
  format: "none",
  anthropic: true,
  image: "data",
  fixtures: new URL("./__fixtures__/", import.meta.url),
});
