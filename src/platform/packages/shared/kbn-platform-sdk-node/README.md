# @kbn/platform-sdk-node

The Node runtime for plugins built on `@kbn/platform-sdk`. It is the TypeScript authoring API plus the process side of the protocol. Other languages implement the same contract from `@kbn/platform-sdk`'s `spec/` and README.

- `definePlugin({ manifest, setup, start?, stop? })`: `setup` runs once per process, at the first init, and returns route implementations (and `onEvent`). `start` and `stop` run in background scopes.
- Route handlers get `(request, scope, response)`. The `scope` is valid only until the handler returns, and carries `principal`, `space`, `locale`, `license`, `signal`, `deadline`, a scoped `logger`, `elasticsearch.asCurrentUser` / `asInternalUser` (the official `@elastic/elasticsearch` client over the host API), `identity` and `licensing`.
- Route validators are anything with `validate(value, context, namespace)`, so `@kbn/config-schema` schemas work and 400 messages match Kibana's.
- `runPlugin(definition)`: the process entry. Reads `KBN_SDK_*` variables, serves the plugin API, prints the readiness line, logs JSON lines to stdout, exits on SIGTERM or when stdin closes (`KBN_SDK_PARENT_WATCH=stdin`).
- `PluginRuntime`: the transport-independent core, used by `runPlugin` and by the host's in-process backend.
- `bootstrap/run_entry.js [--dist] <entry>`: what Kibana spawns. It sets up Node like Kibana does (`@kbn/setup-node-env`, or its `dist` variant in a distributable), then requires the entry.
