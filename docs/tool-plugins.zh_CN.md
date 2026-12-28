# 工具插件

[English](tool-plugins.md) | 简体中文

工具插件让 Athena 多会做一件事：搜索网页、换算单位、往清单里加一条待办。什么时候用，由 Athena 自己判断。可以先看两个现成的：[`unit-converter`](../plugins/unit-converter) 只在本机计算，[`web-search`](../plugins/web-search) 用用户的 Key 去问一个服务。

## 从模板开始

1. 把 [`templates/tool`](../templates/tool) 复制到 `community/<作者>/<名字>/`。
2. 在 `athena-plugin.json` 里把 `id` 改成 `community.<作者>.<名字>`，再改 `meta` 和工具。`id` 定了就不能再改，用户的设置是按它保存的。
3. 在 `src/index.ts` 里写工具，测试放在旁边。
4. 写 `README.md`（用户安装前看到的介绍；中文放在 `README.zh_CN.md`），再画一个 `icon.svg`。

## 清单怎么写

```json
"engines": { "athenaPluginApi": "^1.1.0" },
"meta": { "name": { "en": "Rates", "zh_CN": "汇率" }, "category": "life" },
"contributes": {
  "toolSummary": "Look up currency exchange rates.",
  "tools": [
    {
      "name": "get_rate",
      "title": { "en": "Get exchange rate", "zh_CN": "查汇率" },
      "description": "Returns today's rate between two currencies.",
      "effect": "read",
      "inputSchema": {
        "type": "object",
        "properties": { "from": { "type": "string" }, "to": { "type": "string" } },
        "required": ["from", "to"],
        "additionalProperties": false
      }
    }
  ]
}
```

| 字段            | 说明                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta.category` | `search`（搜索与资料）、`content`（内容处理）、`life`（生活）、`development`（开发）或 `other`（其他）                                                              |
| `toolSummary`   | 一行英文，最多 200 个字符。模型一开始只看得到这一行，需要时才加载工具。写清楚工具用来做什么，不用夸                                                                 |
| `name`          | 小写字母、数字和 `_`，字母开头，最多 32 个字符                                                                                                                      |
| `title`         | 给用户看：安装前会列出来，Athena 询问用户时也会显示。必须有英文                                                                                                     |
| `description`   | 给模型看，用英文，最多 1000 个字符：返回什么、不做什么、要花什么                                                                                                    |
| `effect`        | 这个工具会带来什么改变，见下文                                                                                                                                      |
| `investigation` | 写 `true` 表示 Athena 可以自己主动使用，见下文                                                                                                                      |
| `inputSchema`   | `object` 类型的 JSON Schema，最大 16 KB，不能引用外部内容，最外层不能用 `anyOf`、`oneOf`、`allOf`、`not` 和 `enum`。某个参数只有几个值可用时，在这个参数里写 `enum` |

一个插件有 1 到 32 个工具，不能同时提供模型或 IM 机器人。清单里写了的工具，都要在 `activate` 里注册，否则插件启动不了。

## `effect` 怎么选

Athena 根据 `effect` 决定要不要先问用户。

| `effect` | 工具做什么                           | Athena 怎么处理                                                                                          |
| -------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `local`  | 只在本机计算，不发送也不改动任何东西 | 直接运行                                                                                                 |
| `read`   | 从外面读内容，不改动任何东西         | 检查参数后运行                                                                                           |
| `write`  | 会发送、新建、修改、删除或花钱       | 用户明确要求做这件事就运行，否则先问。从 IM 发来的请求，或者参数里的编号等内容不是用户自己说的，都会先问 |

要看的是用完之后有什么不一样，而不是请求的写法。只用来搜索的 `POST` 是 `read`，会删东西的 `GET` 是 `write`。

| 容易选错的例子                         | `effect` | 为什么                                                            |
| -------------------------------------- | -------- | ----------------------------------------------------------------- |
| 把邮件标为已读                         | `write`  | 用户的邮箱和原来不一样了                                          |
| 生成一份草稿，只返回，不保存到任何地方 | `local`  | 没有发出去，也没有留下什么。如果草稿是请外部服务写的，就是 `read` |
| 把草稿存进用户的账号                   | `write`  | 账号里多了一样东西                                                |
| 查询一个按次数扣额度的服务             | `read`   | 没有改动内容。要在介绍和 `description` 里写明会扣多少             |
| 下单或订阅                             | `write`  | 会花用户的钱                                                      |
| 先查，没有就新建                       | `write`  | 可能会改动内容。最好拆成两个工具                                  |

既能读又能改的工具算 `write`。建议拆开，这样只是查询时不用等用户确认。

### 什么时候要升大版本

大版本要用户同意后才会更新。下面这些改动要升大版本：

- 把工具从 `local` 或 `read` 改成 `write`，或者新增一个 `write` 工具；
- 删掉工具、给工具改名，或者多了一个必填的参数；
- 给原来没有 `investigation` 的工具加上它；
- 原来不交给插件的 Key，现在要交给插件（`givenToPlugin`）。

### `investigation`

Athena 在提醒用户之前，可能会先在后台核实情况，这时没有人可以问。所以它只用写了 `"investigation": true` 的工具，`write` 的工具不能写。用一次就要花用户额度的，不要写，`web-search` 就没有写。

## 写工具

```ts
api.tools.register("get_rate", async (input, { account, signal }) => {
  const pair = new URLSearchParams({ from: String(input.from), to: String(input.to) });
  const response = await api.fetch(
    { account, field: "apiKey", path: `/rate?${pair}` },
    { signal, secret: { key: "apiKey", in: "header", name: "authorization", prefix: "Bearer " } },
  );
  if (!response.ok) throw new Error(`The service answered with status ${response.status}.`);
  return { text: await response.text() };
});
```

- **参数**：Athena 会先按 `inputSchema` 检查，有错就告诉模型。`inputSchema` 表达不了的限制，由工具自己检查。
- **请求**：带 Key 的走 `api.fetch`。它负责附上 Key，并且只发给这个字段的 `sendTo` 写的地址，详见[模型插件说明的「发请求」一节](model-providers.zh_CN.md#发请求)。其他请求可以用全局的 `fetch`。
- **`signal`**：用户点停止，或者超过 60 秒，它就会中止。每个请求都要带上它。
- **结果**：返回 `{ text }`；要带图片时返回 `{ content }`，最多四张 PNG、JPEG 或 WebP，每张不超过 5 MB。只返回模型用得上的内容，不要把服务的回答原样全给。`language` 是 Athena 的界面语言，服务支持多种语言时可以用。
- **出错**：抛出 `Error`，写清楚出了什么问题、能怎么办。模型看到后会告诉用户，大约只保留前 200 个字符。不要把失败当成正常结果返回。`write` 的工具失败后不要自己重试，因为上一次可能已经成功了。
- **设置**：必填的设置还空着时，Athena 不会提供这些工具。

## 测试

`@phi-ai/athena-plugin-sdk/testing` 的 `createTestApi` 给插件的东西和 Athena 给的一样，Key 和地址的规则也一样。外部服务用一个函数代替，测试不访问真实的服务，写法见模板的 `src/index.test.ts`。至少要测：正常的结果、Key 被拒绝、失败时会抛出错误。它不会按 `inputSchema` 检查参数，也不检查工具是否都注册了，这两件事由 Athena 来做。

## 在 Athena 里试

在仓库根目录运行：

```bash
pnpm package community/<作者>/<名字>
```

安装包会写到 `dist/<id>-<version>.athenapkg`。打开**设置 → 插件 → 从文件安装…**选它。自己打的包没有签名，Athena 会提醒。改了代码要重新打包、重新安装。

装好后，让 Athena 做一件要用到这个工具的事，但不要提插件的名字，这样能看出 `toolSummary` 写得够不够清楚。如果是 `write` 工具，试两次：一次说清楚要做什么，一次说得含糊。说得含糊时，Athena 应该先问你。
