# platformSdkHost

Hosts plugins built on `@kbn/platform-sdk`: registers their routes from manifest data, serves the plugin to host API, and runs each plugin in process, in a supervised child process, or as a separately started service (PoC).

The contract, wire protocol and security model are documented in `src/platform/packages/shared/kbn-platform-sdk/README.md`. This plugin is the only place where the SDK touches Kibana core.

## Registering a plugin

A ported Kibana plugin keeps a thin `server/plugin.ts` shim and passes its own router and logger:

```ts
setup(core: CoreSetup, { platformSdkHost }: { platformSdkHost: PlatformSdkHostSetup }) {
  platformSdkHost.registerPlugin({
    manifest,                                                // plain data
    router: core.http.createRouter(),                        // routes are registered on it
    logger: this.initContext.logger.get(),                   // plugin logs go here
    load: async () => (await import('./sdk_plugin')).plugin, // in_process placement
    entry: require.resolve('./process_entry'),               // child_process placement
    config: this.initContext.config.get(),
  });
}
```

For a plugin whose shell keeps a setup/start contract for other Kibana plugins, `registerPlugin` takes `contract: { onEvent }` (events the plugin emits) and returns a handle whose `invoke(method, args, { request })` calls the plugin's contract methods.

`registerPlugin` must be called during setup. The manifest is validated (JSON Schema plus cross-field rules) and negotiated against the host's module versions; an invalid manifest is refused and logged, and an incompatible one keeps its routes, which answer `503 incompatible` with the reasons.

A plugin with no Kibana plugin shell (any language) is declared in `kibana.yml`. Its routes must be under `/api/<id>` or `/internal/<id>`, and it only gets the permissions the operator allows:

```yaml
platformSdkHost.remotes:
  - manifestPath: /path/to/manifest.json
    url: http://127.0.0.1:4000          # http only on loopback; https otherwise
    secret: <at least 32 characters, also given to the service as KBN_SDK_SECRET>
    allowPermissions: []                # e.g. [elasticsearch.internalUser]
```

## Configuration

```yaml
platformSdkHost:
  placement:
    grokdebugger: child_process          # in_process (default) | child_process | { url, secret }
  hostApi:
    host: 127.0.0.1                      # loopback only; not Kibana's public server
    port: 0                              # ephemeral
    maxBodyBytes: 1mb                    # routes may raise it with options.body.maxBytes
  childProcess:
    startupTimeout: 60s
    maxRestarts: 10
    healthCheckInterval: 10s             # 0 disables the liveness check
    maxOldSpaceSize: 512                 # optional, MB
  requestReadyTimeout: 30s               # how long a request waits for a starting plugin
  callbackTimeout: 2m                    # callback deadline when the route sets no idleSocket timeout
  maxScopeLifetime: 10m                  # upper bound for every scope
```

## How a request flows

1. Kibana's router authenticates the user and checks the route's `security`, as for any route.
2. The handler waits for the plugin to be ready, opens a request scope (token, deadline, principal, space, locale, license snapshot) and calls `http_routes_v1_invoke` with the envelope, the forwarded headers and the parsed body.
3. The plugin calls the host API with its secret and the scope token. The dispatcher finds the scope, checks the secret, `needs`, the scope kind and permissions, then runs the module handler with Kibana's real services (e.g. the cluster client scoped to the original request).
4. The plugin answers; the host checks status and headers and returns the response. The scope closes in every case (answer, error, deadline, end user abort).

Lifecycle (`start`, `stop`) and events (`licensing.changed`, `featureFlags.changed`) use background scopes.

## Stateful plugins

Registration as data happens in `registerPlugin`, at setup, for every placement and before any plugin process runs (`server/contributions.ts`):
- saved object types are registered with core (attribute schemas become `create` and `forwardCompatibility` schemas), so migrations run before the child is ready;
- task types become Task Manager definitions. Task Manager claims and schedules as usual; the runner waits for the plugin, opens a background scope with `scope.task` (and the task's fake request, kept here for `as: taskUser`), calls `tasks_v1_run`, and closes the scope when the run ends or Task Manager cancels it;
- EBT event types are registered with the analytics client.

At start the host subscribes to the declared feature flags of plugins that listen to `featureFlags.changed`. Contract calls from the shell (`server/contract_client.ts`) open a request scope from the consumer's `KibanaRequest` or a background scope, as the method declares.

## Layout

- `server/routes.ts`: route registration from the manifest, header allowlists, response mapping
- `server/callbacks.ts`: opens scopes and builds callback envelopes
- `server/scopes.ts`: scope table (opaque token to scope, deadline, abort on close)
- `server/events.ts`: event delivery (license and feature flag changes)
- `server/contributions.ts`: saved object types, task definitions and EBT event types from the manifest
- `server/contract_client.ts`: shell to plugin contract calls
- `server/host_api/modules/`: 1 file per module (name, version, operations with their scope and permission requirements); adding a module does not touch the dispatcher
- `server/host_api/dispatcher.ts`, `server/host_api/server.ts`: authentication, authorization and the HTTP listener
- `server/backends/`: `in_process`, `child_process`, `url`

## Tests

- `node scripts/jest src/platform/plugins/shared/platform_sdk_host`: unit tests with Kibana mocks.
- `node scripts/jest_integration src/platform/plugins/shared/platform_sdk_host`: spawns real plugin processes (child_process and url placement, crash and restart, Kibana restart while a url plugin keeps running, parent death).
