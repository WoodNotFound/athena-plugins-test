用一个只属于你的应用，在飞书或 Lark 里和 Athena 聊天。

### 开始使用

1. 在[飞书](https://open.feishu.cn/app)或 [Lark](https://open.larksuite.com/app) 的开发者后台创建企业自建应用，添加机器人能力。
2. 开通权限 `im:message`、`im:message:send_as_bot`、`im:message.p2p_msg:readonly` 和 `im:resource`。
3. 事件和回调都选择长连接，订阅接收消息和卡片回传交互。
4. 发布一个版本，在 Athena 里用 App ID 和 App Secret 添加机器人。
5. 在飞书或 Lark 里搜索这个机器人，把配对码发给它。

有些企业的每个版本都要管理员审核。

### 能用在哪

- 随时问 Athena，也可以发图片、文件和语音
- 收到它的回复、文件和 Task 结果，用按钮确认它问你的事
- 只在你和机器人的单聊里有效，只认你配对的账号。其他人和群聊都得不到回复。

### 费用和数据

App Secret 只保存在这台 Mac 上，只用来连接你选的飞书或 Lark。

你发给机器人的内容和 Athena 的回复会经过飞书或 Lark 的服务器，并按企业的规则保存。详见[飞书](https://www.feishu.cn/privacy)或 [Lark](https://www.larksuite.com/privacy-policy) 的隐私政策。
