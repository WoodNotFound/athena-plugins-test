让 Athena 在你的 GitHub 仓库里工作。

### 开始使用

1. 安装插件。
2. 在插件的设置里连接你的 GitHub 账号。Athena 会显示一个验证码，在 GitHub 的页面上输入并同意授权。可以连接多个账号。
3. 直接让 Athena 做事，比如：“有哪些 PR 在等我审查？”

### 能做什么

- 搜索和查看仓库、代码、issue 和 PR
- 新建和编辑 issue、PR，评论、审查和合并
- 修改文件、分支和发布版本
- 查看、启动和停止 GitHub Actions 的运行

你的账号能访问的仓库它都能访问，包括私有仓库。它不会向 GitHub 申请删除仓库的权限。有些组织需要先批准 Athena，才能访问组织的仓库。

涉及 issue、PR、评论和合并时，Athena 会先用卡片给你看，除非你已经说清楚要怎么做。

### 数据

Athena 为你的请求读到的内容，会发送给正在使用的 AI 模型。登录信息由 Athena 保存在这台 Mac 上。

### 断开账号

在插件的设置里移除账号。Athena 会从这台 Mac 上删除登录信息，之后不能再使用这个账号。但 GitHub 那边的授权还在。要彻底取消，请在 GitHub 打开 **Settings > Applications > Authorized OAuth Apps**，撤销 Athena 的授权。

卸载插件时，账号会留在这台 Mac 上，但不会被使用；你也可以选择同时断开账号。
