Amazon Bedrock is the AWS service for running models from several companies; use it in Athena with a Bedrock API key.

### Getting started

1. With an AWS account that has a valid payment method, [create a Bedrock API key](https://console.aws.amazon.com/bedrock) under API keys in the console. A short-term key lasts 12 hours at most; a long-term key lasts until the expiry you set, and AWS recommends it only for exploration.
2. Install the plugin, then choose a region and enter the key in its settings. A short-term key works only in the region where it was created.
3. On the Models page, choose Bedrock models for the jobs you want. Athena lists only some of the models on Bedrock.

### Where you can use it

- Conversation
- Looking at pictures

What each model can do differs, so the list on the Models page depends on the job.

### Cost and data

AWS bills your account according to what you use. **Anthropic models are refused if your account, billing address or location is in a country Anthropic does not support**, and some ask you to describe your use case first. What a job needs, such as your conversation, is sent to AWS, and **may be processed in a region other than the one you chose**, in some cases anywhere in the world. AWS says the companies that make the models do not get your prompts or answers. For some models AWS keeps them for up to 30 days to detect abuse. See [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) and the [AWS privacy notice](https://aws.amazon.com/privacy/).
