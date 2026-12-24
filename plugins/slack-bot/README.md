Lets you talk to Athena in Slack, through an app that is yours alone.

### Getting started

1. In Athena, name your assistant, pick a colour and copy the manifest.
2. At [api.slack.com/apps](https://api.slack.com/apps) choose Create New App, From a manifest, and paste it.
3. Under Basic Information, create an app-level token with `connections:write`. Install the app and copy its Bot User OAuth Token.
4. Add the bot in Athena with both tokens, then send it the pairing code in Slack.

Some workspaces let only an administrator install apps.

### Where you can use it

- Asking Athena anything, with pictures, files and voice messages
- Getting its answers, files and results of Tasks, and confirming what it asks with a button
- Only in the direct messages with the app, and only from the account you paired. Everybody else in the workspace gets no answer.

### Cost and data

Slack's agent features need a paid Slack plan. The tokens are kept on this Mac and used only to connect to Slack.

What you write to the app and what Athena answers goes through Slack's servers and is kept in your workspace, under its rules. See Slack's [privacy policy](https://slack.com/trust/privacy/privacy-policy).
