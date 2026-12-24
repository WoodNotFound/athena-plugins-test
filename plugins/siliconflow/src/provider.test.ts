import { twoSiteTests } from "../../../test-support/two-site-provider";
import { createSiliconFlowProvider } from "./provider";
twoSiteTests({
  name: "SiliconFlow",
  create: createSiliconFlowProvider,
  origins: {
    cn: "https://api.siliconflow.cn",
    intl: "https://api.siliconflow.com",
  },
  catalogs: { cn: "siliconflow-cn", intl: "siliconflow" },
  basePath: "/v1",
  probePath: "/v1/models",
  probeMethod: "GET",
  probeSuccess: 200,
  toolChoice: "required",
  format: "json-object",
  image: "images",
  embeddings: true,
  fixtures: new URL("./__fixtures__/", import.meta.url),
});
