import { twoSiteTests } from "../../../test-support/two-site-provider";
import { createMoonshotProvider } from "./provider";
twoSiteTests({
  name: "Moonshot",
  create: createMoonshotProvider,
  origins: { cn: "https://api.moonshot.cn", intl: "https://api.moonshot.ai" },
  catalogs: { cn: "moonshotai-cn", intl: "moonshotai" },
  basePath: "/v1",
  probePath: "/v1/models",
  probeMethod: "GET",
  probeSuccess: 200,
  toolChoice: "required",
  format: "schema",
  vision: true,
  fixtures: new URL("./__fixtures__/", import.meta.url),
});
