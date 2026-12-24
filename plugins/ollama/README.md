Use models that Ollama runs on your own Mac or server in Athena.

### Getting started

1. [Install Ollama](https://ollama.com/download), download the models you want and keep Ollama running. The plugin cannot use it while it is stopped.
2. Install the plugin. In its settings, keep the address if Ollama runs on this Mac, or enter your server's address. A key is only needed if your server asks for one.
3. On the Models page, choose Ollama models for the jobs you want.

### Where you can use it

- Conversation
- Looking at pictures
- Memory and search (embeddings)

What each model can do differs, so the list on the Models page depends on the job.

### Cost and data

Ollama does not charge for running models on your own hardware, and says it does not see your prompts or data then. **Ollama's cloud models are different**: what you send to them goes to Ollama's servers, and they need an Ollama account. You can [turn cloud features off](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features). On computers with less graphics memory Ollama gives models a short [context length](https://docs.ollama.com/context-length) by default, too short for long tasks; it suggests at least 64000 tokens. If you use a server someone else runs, its rules apply. See Ollama's [privacy policy](https://ollama.com/privacy).
