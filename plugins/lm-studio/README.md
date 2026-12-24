Use models that LM Studio runs on your own computer in Athena.

### Getting started

1. [Install LM Studio](https://lmstudio.ai/download) and download the models you want in it.
2. Start its [local server](https://lmstudio.ai/docs/developer/core/server) and keep it running. The plugin cannot use LM Studio while the server is stopped.
3. Install the plugin. In its settings, keep the address if LM Studio runs on this Mac, or enter the other computer's address. A key is only needed if you turned on [authentication](https://lmstudio.ai/docs/developer/core/authentication).
4. On the Models page, choose LM Studio models for the jobs you want.

### Where you can use it

- Conversation
- Looking at pictures
- Memory and search (embeddings, for models that give 1024 numbers)

What each model can do differs, so the list on the Models page depends on the job.

### Good to know

- LM Studio loads a model when it is first asked for, so the first answer can take a while.
- The context length is what the model was loaded with, which can be much shorter than what it can handle. For long tasks, raise it in LM Studio and load the model again.

### Cost and data

Models run on your own hardware: there is nothing to pay per request, and what you send stays on that computer. If you use a server someone else runs, its rules apply. See LM Studio's [privacy policy](https://lmstudio.ai/app-privacy).
