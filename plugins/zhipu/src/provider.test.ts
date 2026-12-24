import { twoSiteTests } from "../../../test-support/two-site-provider";
import { createZhipuProvider } from "./provider";
twoSiteTests({
  name: "Zhipu",
  create: createZhipuProvider,
  origins: { cn: "https://open.bigmodel.cn", intl: "https://api.z.ai" },
  catalogs: { cn: "zhipuai", intl: "zai" },
  basePath: "/api/paas/v4",
  probePath: "/api/paas/v4/chat/completions",
  probeMethod: "POST",
  probeSuccess: 400,
  toolChoice: "auto",
  format: "json-object",
  vision: true,
  image: "data",
  embeddings: true,
  fixtures: new URL("./__fixtures__/", import.meta.url),
});
