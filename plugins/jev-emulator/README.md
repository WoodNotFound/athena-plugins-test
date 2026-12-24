If you have no Jev, a model made for decisions, this plugin lets another model you already use do its job.

> A stand-in is not as good as Jev itself. An approval check could wrongly block something safe, or wrongly let something risky through. It can also be slower and cost more.

### Getting started

1. Make sure the model you want as the stand-in can already be used in Athena.
2. Install this plugin and choose that model as the base model in its settings. To judge screenshots, choose a model that can look at pictures.
3. On the Models page, choose the LLM Jev emulator for Decision.

If clicks on screenshots land in the wrong place, try the other box coordinate format in the settings.

### Where you can use it

- Decisions, such as approval checks

### Cost and data

The plugin needs no key of its own. Each decision is a request to your base model: what has to be judged, which can include parts of your conversation or screenshots, goes to that model's service, which charges for it as usual.
