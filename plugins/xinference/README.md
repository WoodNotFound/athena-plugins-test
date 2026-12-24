Use models that Xinference, an open-source program, runs on your own Mac or server in Athena.

### Getting started

1. [Install Xinference](https://inference.readthedocs.io/en/latest/getting_started/installation.html), start it and launch the models you want. The plugin cannot use it while it is stopped. Since version 3.0 it [requires sign-in by default](https://inference.readthedocs.io/en/latest/user_guide/auth_system.html): create the administrator account in its web page, then an API key there.
2. Install the plugin. In its settings, keep the address if Xinference runs on this Mac, or enter your server's address, and enter the key unless sign-in is turned off.
3. On the Models page, choose Xinference models for the jobs you want.

### Where you can use it

- Conversation
- Looking at pictures
- Memory and search (embeddings)

What each model can do differs, so the list on the Models page depends on the job.

### Cost and data

The open-source program is free to use; you provide the hardware. What a job needs, such as your conversation, is sent to the address you entered. If that is a server someone else runs, how it is kept and used is up to them, so only connect servers you trust.
