一个 Hugging Face 的访问令牌，就能在 Athena 里使用由多家公司运行的开放模型。

### 开始使用

1. 登录 Hugging Face，[创建细粒度（fine-grained）令牌](https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained)，授予「Make calls to Inference Providers」权限。免费账户不含额度，需要购买额度或订阅 PRO。
2. 安装插件，在它的设置里填入令牌。
3. 到「模型」页，为需要的功能选择 Hugging Face 的模型。

### 能用在哪

- 对话
- 看图

### 费用和数据

Hugging Face 按用量收费，价格与运行模型的公司一致，不另加费用。使用模型时，这项功能需要的内容（例如你的对话）**会发给 Hugging Face 再转出去：它表示路由由 OpenRouter 提供支持，模型则由另一家公司运行。**Hugging Face 表示，转发时不保存请求和回复的内容，不含用户数据的日志最多保存 30 天；每家运行模型的公司有自己的数据规定。详见[安全与合规说明](https://huggingface.co/docs/inference-providers/security)和它的[隐私政策](https://huggingface.co/privacy)。
