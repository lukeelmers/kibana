# platformSdkHost

Hosts plugins built on `@kbn/platform-sdk`: registers their routes from manifest data, serves the plugin to host API, and runs each plugin in process, in a supervised child process, or as a separately started service (PoC).

The contract, wire protocol and security model are documented in `src/platform/packages/shared/kbn-platform-sdk/README.md`. This plugin is the only place where the SDK touches Kibana core.

## Registering a plugin

A ported Kibana plugin keeps a thin `server/plugin.ts` shim and passes its own router and logger:

```ts
setup(core: CoreSetup, { platformSdkHost }: { platformSdkHost: PlatformSdkHostSetup }) {
  const handle = platformSdkHost.registerPlugin({
    id: 'myPlugin',
    router: core.http.createRouter(),                        // routes are registered on it
    logger: this.initContext.logger.get(),                   // plugin logs go here
    bundled: {                                               // the artifact in this Kibana build
      manifestPath: require.resolve('./platform_sdk_manifest.json'),
      load: async () => (await import('./sdk_plugin')).plugin, // in_process placement
      entry: require.resolve('./process_entry'),             // child_process placement
    },
    config: this.initContext.config.get(),
  });
  core.status.set(handle.status$);                           // the plugin's state in Kibana's status
}
```

The shell holds no manifest content. Kibana reads the manifest file at setup: the bundled one, or the `manifestPath` of a `url` or `command` placement that runs a separately shipped release. When it connects to a process, it checks by hash that the process serves that same manifest; another release is `incompatible` and retried every `incompatibleRetryInterval`, so deploying the matching release recovers without a restart. A new manifest needs a Kibana restart.

For a plugin whose shell keeps a setup/start contract for other Kibana plugins, `registerPlugin` takes `contract: { methods, events, onEvent }` (the methods the shell forwards and the events it handles, which the manifest must declare, and the event handler) and returns a handle whose `invoke(method, args, { request })` calls the plugin's contract methods.

`registerPlugin` must be called during setup. Admission (`server/admission.ts`) negotiates the protocol first, then validates as far as the host understands the manifest: JSON Schema, cross-field rules, names, routes and permissions. A manifest refused for any reason (invalid, incompatible, a route that collides) registers nothing: no saved object types, tasks, EBT event types or real routes. Its routes answer `503 incompatible` with `details.reason` (`invalid_manifest`, `incompatible`) through placeholders. A placeholder is only registered at a path the plugin may own (under `/api/<id>` or `/internal/<id>`, a route of the manifest bundled with Kibana, or any path of a bundled manifest) and where it collides with nothing; otherwise that path answers 404.

Routes are registered in the host's `start()`, after every plugin's setup, because only then are all routers known. Each SDK route is first claimed in a never-listening hapi server seeded with the routes already registered on the shell routers and the host router, so a collision refuses the plugin (with the conflicting route in the reason) instead of failing Kibana's `http.start()`. Bundled manifests claim first, then `manifestPath` releases, then remotes. Kibana cannot see routes on routers it did not create, so a remote whose id is also a Kibana plugin's id can still collide under `/api/<id>`. A remote whose id equals an SDK shell's id takes that id (remotes register first) and the shell's registration is ignored.

The trust level depends on where the manifest comes from:
- bundled (the shell's `bundled.manifestPath`): reviewed with Kibana, so naming and R10 problems are warnings;
- release (a placement's `manifestPath`): untrusted. Every rule is an error, except what the bundled manifest already has (names, routes outside the owned prefix, R10 problems). Its permissions must be in the placement's `allowPermissions`, or in the bundled manifest's permissions when that is not set;
- remote (`platformSdkHost.remotes`): untrusted. Every rule is an error and permissions must be in `allowPermissions`.

A missing or unreadable `manifestPath`, or one with another id, refuses the plugin at setup (routes of the bundled manifest answer 503). The file is read once, at setup: a change while Kibana runs has no effect until a restart. The path must be absolute.

Operators see each SDK plugin's state in Kibana's status API and in `GET /internal/platform_sdk/plugins` (superuser): placement, manifest source and hash (the source path is only shown here and in logs, never in end-user responses or `/api/status`), state, negotiated module versions and last error, plus manifests refused before registration.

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
    grokdebugger: child_process          # in_process (default) | child_process | { url, secret, manifestPath?, allowPermissions? } | { command, args, manifestPath?, allowPermissions? }
  hostApi:
    host: 127.0.0.1                      # loopback only; not Kibana's public server
    port: 0                              # ephemeral
    maxBodyBytes: 1mb                    # routes may raise it with options.body.maxBytes
  childProcess:
    startupTimeout: 60s
    maxRestarts: 10
    healthCheckInterval: 10s             # 0 disables the liveness check
    maxOldSpaceSize: 512                 # optional, MB
    perPlugin: { maxInFlight: 256, ratePerSecond: 5000, burst: 10000, maxConnections: 128 }   # quota defaults, 1 bucket per plugin
    quotas: { myPlugin: { maxInFlight: 64 } }                         # per-plugin overrides
  requestReadyTimeout: 30s               # how long a request waits for a starting plugin
  incompatibleRetryInterval: 30s         # retry of a process refused at connect
  taskUnavailableRetryDelay: 1m          # task runs while the plugin is unreachable (no attempt used)
  taskIncompatibleRetryDelay: 5m         # task runs while the plugin is refused (no attempt used)
  urlProbeInterval: 30s                  # liveness and manifest hash check of a ready url plugin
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
- `server/manifest_source.ts`: reads manifest files and computes the manifest hash
- `server/introspection.ts`: `GET /internal/platform_sdk/plugins`
- `server/drift.ts`: saved object mappings and model versions against the cluster, at start

## Tests

- `node scripts/jest src/platform/plugins/shared/platform_sdk_host`: unit tests with Kibana mocks.
- `node scripts/jest_integration src/platform/plugins/shared/platform_sdk_host`: spawns real plugin processes (child_process and url placement, crash and restart, Kibana restart while a url plugin keeps running, parent death, a refused release recovering when the matching one is deployed) and runs the SDK conformance kit against the test plugin.
