用一个只属于你的应用，在 Slack 里和 Athena 聊天。

### 开始使用

1. 在 Athena 里给助手起名、选颜色，复制清单。
2. 打开 [api.slack.com/apps](https://api.slack.com/apps)，选 Create New App → From a manifest，粘贴清单。
3. 在 Basic Information 里创建带 `connections:write` 的应用级 token；安装应用，复制 Bot User OAuth Token。
4. 在 Athena 里用这两个 token 添加机器人，再到 Slack 里把配对码发给它。

有些工作区只允许管理员安装应用。

### 能用在哪

- 随时问 Athena，也可以发图片、文件和语音
- 收到它的回复、文件和 Task 结果，用按钮确认它问你的事
- 只在你和应用的私信里有效，只认你配对的账号。工作区里的其他人得不到回复。

### 费用和数据

Slack 的代理功能需要付费版。两个 token 只保存在这台 Mac 上，只用来连接 Slack。

你发给应用的内容和 Athena 的回复会经过 Slack 的服务器，并按工作区的规则保存。详见 Slack 的[隐私政策](https://slack.com/trust/privacy/privacy-policy)。
