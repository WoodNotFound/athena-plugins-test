用你自己的 Gemini API Key，在 Athena 里使用 Google 的模型。

### 开始使用

1. 登录 Google AI Studio，[创建 API Key](https://aistudio.google.com/apikey)。部分模型有免费层级；要用更多，需要开通结算并购买额度。
2. 安装插件，在它的设置里填入 Key。
3. 到「模型」页，为需要的功能选择 Gemini 的模型。语音识别和语音合成也在这里选，音色在「语音」页选。

### 能用在哪

- 对话
- 看图
- 生图
- 记忆和搜索（向量）
- 语音输入、对讲和通话
- 朗读回复
- 生成播客

音色包括 Google 提供的，以及你的 Key 所属项目里自己制作的。Gemini 能生成播客，但不能用来把播客转成文字，因为 Google 只能在 15 分钟以内的录音里分辨说话人。

有些功能（例如生图）可能需要付费层级。

### 费用和数据

付费层级按用量收费，语音主要按识别或生成的音频时长计费。它的 API 只在 [Google 列出的国家和地区](https://ai.google.dev/gemini-api/docs/available-regions)提供，其中不包括中国大陆和香港，并且使用者须年满 18 岁。使用它的模型时，这项功能需要的内容（例如你的对话、你说的话或要朗读的文字）会直接发给 Google。**在免费层级，Google 会用你发送的内容和返回的结果改进它的产品，并且可能有人工查看，所以不要发送敏感内容。**Google 表示，付费层级不会这样做，欧洲经济区、瑞士和英国的用户也不会。两种层级下，它都会在有限时间内保存日志，用于发现滥用。详见 Google 的 [API 条款](https://ai.google.dev/gemini-api/terms)和[隐私政策](https://policies.google.com/privacy)。
