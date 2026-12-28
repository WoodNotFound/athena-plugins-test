用你自己的 OpenAI API Key，在 Athena 里使用 OpenAI 的模型。

**2.0.0 版**不再朗读回复，因为 OpenAI 即将停用相关模型；需要朗读时，请选其他插件的模型。这一版新增了语音识别，可以用于语音输入、对讲和通话。

### 开始使用

1. 登录 OpenAI Platform，充值额度，然后[创建 API Key](https://platform.openai.com/api-keys)。
2. 安装插件，在它的设置里填入 Key。
3. 到「模型」页，为需要的功能选择 OpenAI 的模型。语音识别也在这里选。

### 能用在哪

- 对话
- 看图
- 生图
- 记忆和搜索（向量）
- 语音输入、对讲和通话：把你说的话变成文字

### 费用和数据

OpenAI 按用量收费，语音识别按音频时长计费；新的 API 账户需要预先购买额度。它的 API 只在 [OpenAI 列出的国家和地区](https://developers.openai.com/api/docs/supported-countries)提供，其中不包括中国大陆和香港，在名单之外使用可能导致账户被封停。使用部分模型或功能之前，OpenAI 还可能要求你验证身份。使用它的模型时，这项功能需要的内容（例如你的对话或你说的话）会直接发给 OpenAI。OpenAI 表示，除非你主动同意，否则不用 API 数据训练模型；为发现滥用，日志最多保存 30 天（法律要求时更久），部分功能也会保存数据。详见 [OpenAI 如何处理 API 数据](https://developers.openai.com/api/docs/guides/your-data)和它的[隐私政策](https://openai.com/policies/privacy-policy/)。
