Amazon Bedrock 是 AWS 上运行多家公司模型的服务；用 Bedrock API Key 就能在 Athena 里使用。

### 开始使用

1. 准备一个绑定了有效付款方式的 AWS 账户，在控制台的 API keys 页面[创建 Bedrock API Key](https://console.aws.amazon.com/bedrock)。短期 Key 最长 12 小时；长期 Key 到你设定的期限为止，AWS 只建议用它做试用探索。
2. 安装插件，在它的设置里选择区域并填入 Key。短期 Key 只能在创建它的区域使用。
3. 到「模型」页，为需要的功能选择 Bedrock 的模型。Athena 只列出 Bedrock 上的一部分模型。

### 能用在哪

- 对话
- 看图

每个模型能做的事不一样，所以「模型」页里可选的模型会随功能变化。

### 费用和数据

AWS 按用量向你的账户收费。**如果你的账户、账单地址或所在地属于 Anthropic 不支持的国家或地区，Anthropic 的模型会拒绝请求**，有些还要求你先填写用途说明。功能需要的内容（例如你的对话）会发给 AWS，**并可能在你所选区域之外处理**，有时是全球任意区域。AWS 表示模型厂商拿不到你的输入和回答。部分模型的内容 AWS 会保留最多 30 天用于检测滥用。见[滥用检测说明](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html)和 [AWS 隐私声明](https://aws.amazon.com/privacy/)。
