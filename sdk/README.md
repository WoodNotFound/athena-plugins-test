# Athena plugin SDK

The interface between Athena and its plugins, and the code both sides need.
Athena and every plugin carry a copy of their own, so nothing here may keep
state that the two are meant to share, and an error from the other side is
recognised by its name or code, never with `instanceof`.

| Import                                                   | What it holds                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/athena-plugin`                                         | The manifest and its check, `AthenaPlugin`, and `AthenaPluginApi`: what a plugin gets from Athena |
| `/model-provider`                                        | What a model provider implements: its models, calls and test reports                              |
| `/im-channel`                                            | What an IM channel implements: its messages, cards and connection                                 |
| `/im-helpers`                                            | Markdown, text splitting, streamed replies and a reconnecting loop for IM channels                |
| `/socket-request`                                        | How the address, subprotocols and headers of a socket get the key                                 |
| `/testing`                                               | `createTestApi`: what a plugin gets from Athena, for its tests                                    |
| `/model-category`, `/model-needs`, `/model-provider-pin` | What people choose a model for, and what a model must be able to do for it                        |
| `/model-capabilities`                                    | Reads what OpenRouter and models.dev say about a model                                            |
| `/image-generation`, `/request-images`                   | Picture requests and answers, and the pictures in a conversation                                  |
| `/decisions-wire`                                        | Requests to and answers from a decision model                                                     |
| `/address-class`                                         | Whether an address is on this Mac, on the local network or public                                 |
| `/mask-secrets`                                          | Takes keys out of a text before it is shown or logged                                             |
| `/errors`                                                | Errors a plugin throws for Athena to recognise                                                    |
| `/testing`                                               | A stand-in for `AthenaPluginApi`, for a plugin's tests                                            |
| `/package-format`                                        | A package and the list of plugins: their signatures and limits                                    |
| `/store-index`                                           | What is in the list of plugins                                                                    |
| `/version`                                               | Compares versions, and says which interface a plugin works with                                   |

A plugin brings one kind of thing: models, tools, the use of a connected
service, or an IM channel. `api.host.supports(kind)` says whether this Athena
runs that kind.

A plugin says which version of the interface it needs in
`engines.athenaPluginApi`. An addition raises the minor version; a change that
breaks an existing plugin raises the major version.

As a package it has compiled code and types. TypeScript finds the types only with
`"moduleResolution": "bundler"`, and needs `@types/node`.

Files here may import only each other and Node's own modules. Only
`/im-helpers` has a dependency, `marked`, to read Markdown. Code of others that
is part of these files is named in `THIRD_PARTY_NOTICES.md`.
