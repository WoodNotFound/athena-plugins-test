# 怎么写模型插件

[English](model-providers.md) | 简体中文

模型插件把 Athena 接到一家厂商：用户安装插件、填 Key，然后在「模型」页选这家的模型。本文对应接口 1.1。类型说明见 [`sdk/`](../sdk/README.md)。

## 从现成的改起

把 `plugins/deepseek/` 复制到 `community/<作者>/<名字>/`：厂商有 AI SDK 包时，它是最短的例子。厂商用的是 OpenAI 的 Chat Completions 格式，就复制 `plugins/nvidia/`。放进 community 后，引用 `shared/` 要多一层（`../../../../shared/…`）。

```text
<名字>/
├── athena-plugin.json     插件的声明
├── README.md              英文介绍
├── README.zh_CN.md        其他语言的介绍，可选
├── icon.svg 或 icon.png
├── images/                介绍里用到的图
├── assets.json            超过 5 MB、不放进 git 的文件
└── src/
    ├── index.ts           声明和 `activate`
    ├── provider.ts
    ├── provider.test.ts
    └── data/              必须写下来的模型名
```

然后在 Athena 里试：

```bash
pnpm package community/<作者>/<名字>
```

安装包会写到 `dist/`。打开**设置 → 插件 → 从文件安装…**选它。改了代码要重新打包、重新安装。

## athena-plugin.json

| 字段                      | 怎么写                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `manifestVersion`         | `1`                                                                                |
| `id`                      | `community.<作者>.<名字>`。发布后不能改，用户的设置存在它名下                      |
| `version`                 | 三段，如 `1.0.0`。每次发布都要升                                                   |
| `engines.athenaPluginApi` | `^1.0.0`；下文注明的地方写 `^1.1.0`                                                |
| `meta.name`               | 至少写 `en`                                                                        |
| `meta.summary`            | 一句话，最多 80 个字符，至少写 `en`                                                |
| `meta.category`           | `vendor`（厂商）、`cloud`（聚合平台）、`local`（自己的服务器）、`decision`（决策） |
| `meta.icon`               | 不用写，会自动找 `icon.svg` 或 `icon.png`                                          |
| `main`                    | 随便写。打包时会合成一个 `index.mjs` 并改好                                        |
| `settings`                | 要用户填的内容                                                                     |
| `contributes.providers[]` | 通常只有一个：`id`、`name`、`supports`、`offers`                                   |

`supports` 是代码能回答的请求类型，以及能做的[语音工作](#听和说)，顺序要和代码里注册的一样。`offers` 是页面上显示的用途：`chat`、`vision`、`embedding`、`image`、`speech`、`listen`、`decision`。

文字可以写 `en`、`zh_CN`、`zh_TW`、`ja`、`ko`、`de`、`es`、`fr`、`nl`，缺的显示英文。

### 设置

| `type`                     |                                             |
| -------------------------- | ------------------------------------------- |
| `secret`                   | Key。必须写 `sendTo`                        |
| `url`                      | 地址。`default` 是表单里预先填好的值        |
| `select`                   | 从 `options` 里选一个                       |
| `text`、`number`、`switch` | `number` 可以加 `min`、`max`                |
| `modelChoice`              | 选另一个插件的模型，要满足 `needs` 的每一条 |

`sendTo` 是 Key 唯一能发往的地址，Athena 不会把它发到别处：

- 固定地址：`"sendTo": "https://api.example.com"`；
- 旁边的一个 `url` 字段：`"sendTo": "baseUrl"`；
- 旁边的一个 `select`，用于有多个站点的厂商。它必须是必填，每个选项有自己的 `value` 和 `origin`。`origin` 是不带路径的 `https` 地址：

```json
"site": {
  "type": "select",
  "required": true,
  "options": [
    { "value": "cn", "label": { "en": "China", "zh_CN": "中国站" }, "origin": "https://api.example.cn" },
    { "value": "intl", "label": { "en": "International", "zh_CN": "国际站" }, "origin": "https://api.example.com" }
  ]
},
"apiKey": { "type": "secret", "required": true, "sendTo": "site" }
```

表单打开时选中已保存的 Key 所属的站点；还没有 Key 时，选中第一个选项。换站点要换 Key：Key 是必填时，只换站点不填 Key 会被拒绝；不是必填时，旧 Key 会被去掉。代码里用 `await account.settings.get()` 读用户的选择，也可以让 Athena 自己找到地址，见[发请求](#发请求)。

`url` 的 `default` 会像用户填的地址一样保存。它必须是 `https` 地址，或者 `localhost`、内网 IP 的 `http` 地址，否则插件装不上。

要支持多个连接（例如两台服务器），把字段写在 `contributes.providers[].instances.fields`。这时模型带 `instanceId`，请求里有 `call.instanceId`，保存前的检查用 `validateInstance`。它的 `fetch(field, path, init)` 填的是 `url` 字段的名字，不是地址。只有一台服务器就不需要连接：`url` 也可以直接写在 `settings` 里。

### 插件自己要用 Key

代码看不到 Key：由 Athena 写进请求。如果厂商要用 Key 给请求签名，或它自己的包一定要拿到 Key，就在这个字段上写明：

```json
"secretKey": { "type": "secret", "sendTo": "https://api.example.com", "givenToPlugin": true }
```

再用 `account.secrets.get("secretKey")` 读取；要读某个连接的 Key，把 `instanceId` 也传进去。这要求 `engines.athenaPluginApi` 写 `^1.1.0`。

- 当前设置里的地址没有保存过 Key 时，返回 `undefined`。字段没写 `givenToPlugin` 时，报错 `secret_not_given`。
- 只能读这个插件自己的字段，读不到别的插件的 Key。
- 要在保存之前检查这样的 Key，用 `validateSettings` 和 `validateInstance` 收到的 `secret`：`await secret("secretKey")`。
- 安装前会告诉用户；已发布的插件开始要 Key 时，必须升主版本。
- 用户可能换了 Key，所以每次用都重新读。不要写进日志、不要返回、不要保存。Athena 会从插件的日志、错误、回答和保存的内容里去掉交给它的 Key，但这只是防止失误。

## 代码

`src/index.ts` 导出一个对象，包含声明和 `activate`。`activate` 只注册 provider，不发请求，10 秒内完成。

```ts
import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createExampleProvider } from "./provider";

export const examplePlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createExampleProvider(api));
  },
};
```

### 用 AI SDK 包

`createAiSdkProvider`（`shared/ai-sdk/provider.ts`）就是完整的 provider：它把请求转成 SDK 的调用，再把结果转回来，给请求加上 Key，并原样转达厂商拒绝的理由。插件只要给出地址、模型，以及厂商不接受什么（`rules`，见 `shared/ai-sdk/rules.ts`）。完整例子见[英文版](model-providers.md#with-an-ai-sdk-package)或 `plugins/nvidia/src/provider.ts`。

- `PLACEHOLDER_KEY`、`context.baseUrl`、`context.fetch` 三样都要交给 SDK。少一样，它就会去读环境变量，或绕过 Athena。真正的 Key 由 Athena 写入，SDK 自己加的其他 Key 或登录头都会被去掉。
- 地址由用户填时，`address` 写 `{ field: "baseUrl", path: "/v1" }`；服务器可能不要 Key 时，把 Key 设为 `optional`。
- `context.fetch` 只把 Key 发给厂商自己的地址。对其他 https 地址的 GET 算下载：不带请求头，最大 20 MB。其他的一律拒绝。
- `supports` 由给出的模型种类决定，顺序是 `responses`、`chat`、`embeddings`、`image`、`transcribe`。厂商的听和说另外加到它返回的 provider 上，写法见 `plugins/gemini/src/provider.ts`。
- 向量的维数通过 `embedding.size`（这个 SDK 自己的选项）告诉 SDK；SDK 有通用的维数字段时，用 `embedding.dimensions`。
- 需要长连接的 SDK 在这里用不了：`context` 只有 `fetch`。
- 新的 `@ai-sdk/*` 包写进 `package.json`，版本号要写死。
- 自己抛的错误，用代码当消息，例如 `output_limit_unknown`。别的消息会被换成错误的名字，因为 SDK 的错误里可能有整段对话。

### 发请求

带用户 Key 的请求用 `api.fetch`：Athena 负责附上 Key，并且只发给保存这个 Key 时对应的地址。插件不需要读到 Key：

```ts
api.fetch("https://api.example.com/v1/models", {
  account,
  secret: { key: "apiKey", in: "header", name: "authorization", prefix: "Bearer " },
});
```

- 写死的地址必须是公网 `https`。用户填的地址写成 `api.fetch({ account, field: "baseUrl", path: "/v1/models" }, …)`，只有这样才能访问 `http` 和内网，而且 `http` 只能用于内网。这样的地址如果后来通到了另一种网络（从公网变成内网，或者反过来），请求会被拒绝，错误是 `address_class_changed`。
- `field` 也可以写 Key 的字段：`api.fetch({ account, field: "apiKey", path }, …)` 会发往它的 `sendTo` 对应的地址，代码不用管用户选了哪个站点。`path` 从这个地址开始，不能通到别的地址。
- `api.fetch` 不跟随重定向。
- `secret` 里写 `optional: true`，没有 Key 时也能发。
- 也可以用全局的 `fetch` 和 `WebSocket`。Athena 不会给这样的请求附上 Key，也不检查地址，所以上面几条对它不适用。带 Key 的长连接用 `api.webSocket` 打开。
- 不用 `createAiSdkProvider`、直接用 AI SDK 包时，把 `api.fetch` 或调用它的函数作为 `fetch` 传给 SDK。不传，它就会用全局的 `fetch`，发出的请求不带 Key。测试里 `test-support/harness.ts` 会让全局的 `fetch` 直接报错，这样就能发现漏传的 SDK。

### 模型列表

`listModels` 限 10 秒。模型出现在哪里由 `kinds` 和 `capabilities` 决定：

| 位置                 | 需要                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------- |
| 对话、记忆           | `responses`，且 `tools` 不是 `false`                                                          |
| 视觉                 | `responses`，且 `vision` 不是 `false`                                                         |
| 安全检查             | `chat`                                                                                        |
| 向量                 | `embeddings`，且 `embeddingDimensions` 是 `1024` 或不知道                                     |
| 图片                 | `image` 或 `images`                                                                           |
| 语音输入、通话里的听 | `hearLive`，且写了 `partials: true`                                                           |
| 对讲、语音消息       | `hearFile` 或 `transcribe`                                                                    |
| 把播客转成文字       | `hearFile`，且 `speakersUpToSeconds` 至少是 `7200`；写了 `maxSeconds` 时，它也不能小于 `7200` |
| 朗读                 | `speak` 或 `speech`                                                                           |
| 通话的声音           | `speak`，且写了 `streams: true`                                                               |
| 播客的声音           | `speak`，且写了 `direction: true`                                                             |
| 决策                 | `decisions`                                                                                   |

- **不知道就不写。** 写 `false` 会让模型从那个位置消失。
- **语音是例外。** 表里语音的要求写在 `capabilities.speech` 里，其中 `partials`、`speakersUpToSeconds`、`streams` 和 `direction` 必须写明，不写，模型就不会出现在那个位置。见[听和说](#听和说)。
- 每个模型都写 `kinds`。没写的模型用户可以选，但 Athena 不会自己选它。只能做向量的模型不能写 `responses`。
- 厂商列表里没说的，用 `describeModels`（`shared/vendor-models.ts`）从 models.dev 和 OpenRouter 补。问厂商之前先调用 `publicCatalogs(api).warm(options?.asked)`，它抛出的 `PartialModelCatalogError` 不要拦。
- 代码里不写模型名。必须写下来的放在 `src/data/`，并注明原因。

### 检查 Key

Key、它发往的地址或必填字段有变化时，保存插件自己的设置之前会调用 `validateSettings`，限 10 秒。它抛出任何错误都会拒绝保存，原来的设置不变。用 `checkKey`（`shared/check-key.ts`）：

```ts
validateSettings: ({ fetch }, account) =>
  checkKey(() => fetch("https://api.example.com/v1/key", { account, secret })),
```

- 用传进来的 `fetch`：只有它拿得到正要保存的 Key。
- **先确认乱写的 Key 会被拒绝。** 有些厂商的模型列表谁都能读。
- 用户会看到 `key_rejected`、`address_unreachable`、`vendor_unavailable` 或 `vendor_refused` 对应的说明，以及厂商的原话。Athena 会去掉里面的 Key，并截短。
- 401 和 403 表示 Key 不对，2xx 和 429 表示 Key 可用。厂商的回答不是这样时，给 `checkKey` 传 `rejects` 或 `accepts`：`checkKey(send, { rejects: (status, body) => … })`。
- 插件有自己的页面（声明里的 `ui`）时，Key 和其他必填字段要放在同一次 `settings.set` 里。只保存其中一部分会被拒绝，错误是 `required_field_missing`。
- 插件自己调用的 `account.settings.set` 不经过这项检查。

### 回答

- `body.stream` 为 `true` 时，收到一段就转一段。
- 每个请求都带上 `call.signal`：用户点停止，厂商那边也要停。
- 厂商拒绝时，状态码和内容原样返回。
- 不要重试，也不要换成别的模型。这由 Athena 决定。
- 做不到就说明，不要悄悄丢掉图片或工具。
- 向量是 1024 维。请求里不会写，插件要自己向厂商要。

### 听和说

`supports` 里有三项语音能力，每一项都要在 provider 上写一个同名的方法。`engines.athenaPluginApi` 要写 `^1.1.0`。

| 能力       | 做什么                        | Athena 用在哪        |
| ---------- | ----------------------------- | -------------------- |
| `hearLive` | 边说边转成文字                | 语音输入和通话       |
| `hearFile` | 把整段录音转成文字            | 对讲、语音消息、播客 |
| `speak`    | 逐字读出文字，还需要 `voices` | 朗读、通话、播客     |

写了能力却没有对应的方法，或者有方法却没写能力，插件都启动不了。类型和每个调用的含义见 `sdk/src/speech.ts`。断句、打断、切分文字、重试和播放都由 Athena 负责，插件一次只做一件事。

有两种请求能代替其中一部分：没有 `hearFile` 时，对讲和语音消息会用 `transcribe`；没有 `speak` 时，朗读会用 `speech`。它们不能用在别处。

模型能做什么写在 `capabilities.speech` 里，`kinds` 里写能力的名字。每种用途要求什么，见[模型列表](#模型列表)里的表：

```ts
{
  id: "example-listen",
  kinds: ["hearLive"],
  capabilities: { speech: { hearLive: { partials: true, words: 100 } } },
}
```

- 模型做得到时，`partials`、`speakersUpToSeconds`、`streams` 和 `direction` 一定要写。不写就当作做不到，需要它的用途里不会出现这个模型。
- `maxSeconds` 和 `languages` 不知道可以不写。写了 `languages`，里面又没有用户的语言，这个模型就不会提供给他。`transcribe` 和 `speech` 不做这项检查。

各个方法：

- **`hearLive`** 一次收到一段话，最长 20 秒，格式是 PCM16、单声道、16 kHz。`audio` 结束就是在要最终的文字。每个 `partial` 都是这段话到目前为止的全部文字，`final` 只在最后出现一次。厂商只收整段录音时，不写 `hearLive`，改写 `hearFile`。
- **`hearFile`** 用 `file.read()` 读录音，每次调用都从头开始。录音本来就在磁盘上时才有 `file.path`，不要依赖它，也不要把声音写成文件。只有用 `speakersUpToSeconds` 说明能分辨说话人的模型，才会被要求 `speakers`。
- **`speak`** 返回 PCM16、单声道、24 kHz 的声音。`voice` 是 `voices` 里某个声音的 id；不认识的要报错，不要换成别的。`speed` 只会在模型写明的范围内。`direction` 用平常的话说明怎么读，由插件转成厂商看得懂的写法。
- `languages` 把最可能的排在前面，`words` 把最重要的排在前面，能用多少用多少。
- `signal` 中止时，停下手里的工作。

出错时抛出 `SpeechError`，代码是下面几个之一，这样 Athena 才分得清是 Key 被拒绝还是连接断了：

| 代码           | 什么时候用                                   |
| -------------- | -------------------------------------------- |
| `key_rejected` | 厂商不接受这个 Key                           |
| `quota`        | 账户额度用完，或者请求太频繁                 |
| `unreachable`  | 没有回应或连接断开，值得再试                 |
| `unsupported`  | 模型做不到：声音、语言、长度或文件类型不支持 |
| `refused`      | 厂商因为别的原因拒绝                         |

`detail` 是写进日志的。只写状态码和厂商的错误代码（`429 concurrent_limit_exceeded`），不要写厂商的原话，里面可能有用户说过的内容。

带用户 Key 的长连接用 `api.webSocket(target, init)` 打开。它返回一个只能连接这个地址的 `WebSocket` 构造函数，规则和 `api.fetch` 一样，Key 由 Athena 写入。厂商自己的包如果接受 `webSocket`，也可以把它传进去，Key 写 `PLACEHOLDER_KEY`：

```ts
async hearLive(call) {
  const { account } = call;
  const Socket = await api.webSocket("wss://api.example.com", { account, secret });
  return hearOverSocket(new Socket("wss://api.example.com/v1/listen"), call, liveWire());
},
```

用户更换或删除 Key、地址后，已有的连接会关闭，这个构造函数会抛出 `connection_changed`。所以每次连接都要重新获取，并且带上 `account`：不带的话，任何一个账号换了 Key 都会关掉这条连接。

`shared/speech/` 里有现成的代码：

- `live-socket.ts`：`hearOverSocket` 通过长连接听完一段话。插件给它一个 `LiveWire`，说明厂商会发来什么、要收到什么。
- `failures.ts`：`answered` 把被拒绝的请求变成 `SpeechError`，只带厂商的错误代码，不带原话。
- `at-once.ts`：`createAtOnce` 让同时进行的请求不超过厂商对一个账户的限制，遇到 429 会再试。播客、朗读和通话可能同时发请求，彼此并不知道。
- `wav.ts`：`soundOfWav` 把任何采样率的 WAV 文件转成 `speak` 要返回的声音。

`plugins/elevenlabs/` 只做听和说，用到了前三个。

## 隐私

插件运行在 Athena 里面，权限和 Athena 一样。

- Key、对话、厂商返回的错误对象都不写进日志。用 `api.log`，不用 `console`。
- 除了用户选的厂商，不把内容发给任何人，不加统计。
- 不在两次请求之间保存用户的数据：同一个插件会服务多个账号。

## 介绍和图标

介绍先用一句话说明是什么，再写怎么开始（带申请 Key 的链接）、能用在哪、费用和数据去向。用平常的话写，不提模型名。只写在厂商网站上查证过的内容。厂商会用数据训练、只服务部分地区、只供试用的，要写明。HTML 和脚本不会显示。最大 256 KB。

图标小于 64 KB，显示在白底上。SVG 要有数字的 `width` 和 `height`，路径里的数字不能连在一起，否则 macOS 画不出来。厂商图标可以从 Lobe Icons 取（在空文件夹里运行 `npm pack @lobehub/icons-static-svg@1.107.0`，不要写进 `package.json`）；那里没有的，从厂商自己的网站取。再用这个工具整理：

```bash
node tools/tidy-svg.mjs <下载的>.svg <插件文件夹>/icon.svg
```

来源要写进 `NOTICE`。

## 大文件

超过 5 MB 的文件不放进 git，写在 `assets.json` 里，打包时下载并核对。格式见[英文版](model-providers.md#large-files)。安装包最大 64 MB、10,000 个文件。

## 测试

`createTestApi`（`@phi-ai/athena-plugin-sdk/testing`）给插件的东西和 Athena 一样，对 Key 和地址的规则也一样，厂商由一个函数代替。用 AI SDK 的 provider 可以用 `test-support/harness.ts`。测试里不用真实 Key、真实厂商和用户数据。

测试语音时，`test-support/vendor-socket.ts` 的 `vendorSockets()` 代替厂商那一端的长连接，把它的 `webSocket` 传给 `createTestApi` 或 `harness.ts`。`test-support/wav.ts` 可以生成 WAV 文件。

`sdk/fixtures/requests/` 里有 Athena 发出的请求和插件回答的样本。怎么和它们比较，回答有意改变后怎么重新保存，见 `test-support/requests.ts`。

提 PR 之前，用自己的 Key 在 Athena 里试：

- 乱写的 Key 会被拒绝，提示看得懂；
- 每个模型只出现在它做得到的地方；
- 回答到一半点停止，立刻停；
- 连续调用两次工具，再追问一句；
- `offers` 里写的每一项；
- 余额不足时，能看到厂商给的原因。

## 装不上

| 代码                         | 原因                               |
| ---------------------------- | ---------------------------------- |
| `package_not_ours`           | id 以 `ai.phi.` 开头，但包没有签名 |
| `package_tampered`           | 包被改过或已损坏                   |
| `package_blocked`            | 这个版本已停用                     |
| `secret_send_to_required`    | `secret` 没写 `sendTo`             |
| `provider_supports_mismatch` | 声明和代码里的 `supports` 不一致   |
| `secret_origin_mismatch`     | 请求发往的地址和 `sendTo` 不同     |
| `redirect_forbidden`         | 厂商返回了重定向，请直接写最终地址 |
