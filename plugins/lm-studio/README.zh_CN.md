在 Athena 里使用 LM Studio 在你自己电脑上运行的模型。

### 开始使用

1. [安装 LM Studio](https://lmstudio.ai/download)，在里面下载需要的模型。
2. 启动它的[本地服务器](https://lmstudio.ai/docs/developer/core/server)，并保持运行。服务器没有启动时插件无法使用。
3. 安装插件。在它的设置里，如果 LM Studio 就在这台 Mac 上，保留默认地址；否则填入那台电脑的地址。只有开了[身份验证](https://lmstudio.ai/docs/developer/core/authentication)才需要填 Key。
4. 到「模型」页，为需要的功能选择 LM Studio 的模型。

### 能用在哪

- 对话
- 看图
- 记忆和搜索（向量，需要能给出 1024 个数的模型）

每个模型能做的事不一样，所以「模型」页里可选的模型会随功能变化。

### 使用前了解

- LM Studio 在第一次用到某个模型时才加载它，所以第一次回答可能要等一会儿。
- 上下文长度以加载模型时的设置为准，可能比模型本身支持的短很多。要做长任务，先在 LM Studio 里调大，再重新加载模型。

### 费用和数据

模型在你自己的硬件上运行，不按次收费，发送的内容也只留在那台电脑上。如果用的是别人运行的服务器，则按对方的规定。详见 LM Studio 的[隐私政策](https://lmstudio.ai/app-privacy)。
