Use the models you have deployed in your own Microsoft Azure resource, in Athena.

### Getting started

1. With a paid Azure subscription, [create a resource and deploy models](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/deploy-foundry-models) in the Microsoft Foundry portal. A deployment's detail page shows the endpoint and the key.
2. Install the plugin, then enter the endpoint, the key and the names of your deployments in its settings.
3. On the Models page, choose your deployments for the jobs you want.

### Where you can use it

- Conversation
- Looking at pictures
- Making pictures
- Memory and search (embeddings)

### Cost and data

Azure bills the use to your Azure subscription; free and trial subscriptions may not be able to deploy these models. When you use a deployment, what that job needs, such as your conversation, is sent to your Azure resource. Microsoft says this data is not available to OpenAI and is not used to train models without your permission. It monitors for abuse, and flagged content may be stored and reviewed, including by people. **With a Global or Data Zone deployment, data may be processed outside your resource's region.** See [Microsoft's data and privacy notes](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) and [privacy statement](https://privacy.microsoft.com/en-us/privacystatement).
