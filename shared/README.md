# Shared code of the Athena plugins

What several plugins need, above all those of model vendors: requests and answers of
AI SDK packages, lists of models, key checks, speech, and requests of IM bots.

Every file is an entry of its own:

```ts
import { createAiSdkProvider } from "@phi-ai/athena-plugin-shared/ai-sdk/provider";
import { checkKey } from "@phi-ai/athena-plugin-shared/check-key";
```

The guide to model providers in the repository, `docs/model-providers.md`, says what
the entries are for. The plugins of the repository import the same files by their path,
such as `../../../shared/check-key`.

A plugin packs its own copy, in the exact version its `package.json` names. So any
version may change what is here, and no plugin that is built already notices.

It works with the `@phi-ai/athena-plugin-sdk` of the plugin. TypeScript needs
`"moduleResolution": "bundler"`, `@types/node`, and for
the types of `@ai-sdk/provider` either `@types/json-schema` or `"skipLibCheck": true`.
