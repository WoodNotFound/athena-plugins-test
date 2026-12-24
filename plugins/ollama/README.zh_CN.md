在 Athena 里使用 Ollama 在你自己的 Mac 或服务器上运行的模型。

### 开始使用

1. [安装 Ollama](https://ollama.com/download)，下载需要的模型，并保持 Ollama 运行。它没有启动时插件无法使用。
2. 安装插件。在它的设置里，如果 Ollama 就在这台 Mac 上，保留默认地址；否则填入服务器地址。只有服务器要求时才需要填 Key。
3. 到「模型」页，为需要的功能选择 Ollama 的模型。

### 能用在哪

- 对话
- 看图
- 记忆和搜索（向量）

每个模型能做的事不一样，所以「模型」页里可选的模型会随功能变化。

### 费用和数据

在自己的硬件上运行模型不需要向 Ollama 付费，它表示此时看不到你的输入和数据。**Ollama 的云端模型不一样**：发给它们的内容会传到 Ollama 的服务器，并且需要 Ollama 账号。你可以[关闭云端功能](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features)。在显存较小的电脑上，Ollama 默认给模型的[上下文长度](https://docs.ollama.com/context-length)很短，做不了长任务；它建议至少 64000 tokens。如果用的是别人运行的服务器，则按对方的规定。详见 Ollama 的[隐私政策](https://ollama.com/privacy)。
