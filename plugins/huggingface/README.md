One Hugging Face token gives Athena open models run by several companies.

### Getting started

1. Sign in to Hugging Face and [create a fine-grained token](https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained) with the permission "Make calls to Inference Providers". A free account has no included credits, so buy some or subscribe to PRO.
2. Install the plugin and enter the token in its settings.
3. On the Models page, choose Hugging Face models for the jobs you want.

### Where you can use it

- Conversation
- Looking at pictures

### Cost and data

Hugging Face charges by use, at the running company's rate with no added fee. When you use a model, what that job needs, such as your conversation, **is sent to Hugging Face and passed on: it says its routing is powered by OpenRouter, and another company runs the model.** Hugging Face says it does not store the content of requests or responses when routing and keeps logs without user data for up to 30 days; each company that runs a model has its own data rules. See [security and compliance](https://huggingface.co/docs/inference-providers/security) and its [privacy policy](https://huggingface.co/privacy).
