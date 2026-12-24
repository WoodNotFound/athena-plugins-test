在 Athena 里使用开源程序 Xinference 在你自己的 Mac 或服务器上运行的模型。

### 开始使用

1. [安装 Xinference](https://inference.readthedocs.io/zh-cn/latest/getting_started/installation.html)，启动它并加载需要的模型。它没有启动时插件无法使用。从 3.0 版起它[默认要求登录](https://inference.readthedocs.io/zh-cn/latest/user_guide/auth_system.html)：先在它的网页里创建管理员账号，再创建 API Key。
2. 安装插件。在它的设置里，如果 Xinference 就在这台 Mac 上，保留默认地址；否则填入服务器地址。除非已关闭登录验证，否则还要填入 Key。
3. 到「模型」页，为需要的功能选择 Xinference 的模型。

### 能用在哪

- 对话
- 看图
- 记忆和搜索（向量）

每个模型能做的事不一样，所以「模型」页里可选的模型会随功能变化。

### 费用和数据

开源版程序可以免费使用，硬件由你自己提供。功能需要的内容（例如你的对话）会发到你填写的地址。如果那是别人运行的服务器，内容如何保存和使用由对方决定，所以只接入你信任的服务器。
