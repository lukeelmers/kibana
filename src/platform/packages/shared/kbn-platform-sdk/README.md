# @kbn/platform-sdk

The platform SDK contract. It defines what a Kibana plugin may ask of the platform when its server code runs outside Kibana's process, in any language, and how the 2 sides talk.

This package is the source of truth for that contract: the module catalog, the plugin manifest, the wire protocol (OpenAPI and JSON Schema documents plus matching TypeScript types), version negotiation and the error envelope. It contains no runtime. The Node runtime is `@kbn/platform-sdk-node`, and the Kibana side is the `platformSdkHost` plugin.

This is proof of concept code. See "What is PoC-grade" at the end.

## Rules

1. The package imports nothing from core, from plugins or from Node-only modules (not even types). It must load in any JavaScript runtime and read as a specification.
2. Every value that crosses the boundary is JSON. Functions, class instances, dates, buffers and streams are rejected.
3. A plugin declares what it uses. Each platform API belongs to exactly 1 catalog module, and a plugin may only call modules listed in its manifest `needs`. Privileged access is a declared `permission`.
4. Everything Kibana must know before the plugin starts is static data in the manifest. Routes, and later saved object types, settings, features and task types, are declared rather than registered imperatively.
5. The documents in `spec/` are normative. The TypeScript types follow them, and the tests fail when the 2 drift apart.
6. Kibana is the only ingress and the only authentication authority. A plugin never receives a `KibanaRequest`, cookies or user credentials, and has no authority outside a scope Kibana opened for it.

## Layout

| Path | Contents |
| --- | --- |
| `spec/host.openapi.yaml` | API served by Kibana (the host) and called by plugins |
| `spec/plugin.openapi.yaml` | API served by a plugin process and called by the host, plus the process contract |
| `spec/manifest.schema.json` | JSON Schema (draft 2020-12) for the plugin manifest |
| `spec/examples/` | Valid and invalid manifests, used by the tests on both validators |
| `scripts/check_spec.js` | Validates the OpenAPI documents (swagger-parser) and manifests (Ajv) |
| `src/catalog.ts` | Module catalog, with the permissions and event types each module owns |
| `src/manifest.ts` | Manifest type and `validateManifest` (the JSON Schema plus cross-field rules) |
| `src/negotiate.ts`, `src/versions.ts` | Version negotiation |
| `src/protocol.ts` | Operation tables, envelopes, headers, readiness line, environment variables |
| `src/errors.ts` | Error codes, statuses and envelope |
| `src/modules/*.ts` | Per-module types and header allowlists |

Tests: `src/*.test.ts` (unit) check the TS bindings against the documents. `integration_tests/spec.test.ts` runs `scripts/check_spec.js` in a plain Node process (Kibana's Jest setup forbids the code generation Ajv and swagger-parser use) and checks that both OpenAPI documents are valid and that Ajv and `validateManifest` agree on every example.

## Module catalog

A module has a dotted name and versions of the form `"<major>.<minor>"`. Modules version independently. Adding a module or a version does not change the protocol version. Each module is identified by a remotable `RemoteToken` with owner `core`.

| Module | Status | Surface |
| --- | --- | --- |
| `logging` | implemented, implicit | Structured logger in the plugin; records are re-logged by Kibana under the plugin's logger |
| `config` | implemented, implicit | Plugin configuration delivered at init |
| `http.routes` | implemented | Routes declared in the manifest, served by callback |
| `elasticsearch` | implemented (1.1) | Requests as the current user, as the internal user with the `elasticsearch.internalUser` permission, or (1.1) as the task's user in a task run |
| `licensing` | implemented | License snapshot in each request scope, a host call, and the `licensing.changed` event |
| `identity` | implemented | Current user of a request scope |
| `savedObjects.types` | implemented | Saved object types as manifest data (declarative model versions only), registered by Kibana at setup |
| `savedObjects.client` | implemented | Saved objects CRUD, bulk, find and point in time as the current user, or as an internal repository limited to the plugin's own types (`savedObjects.internalUser`) |
| `tasks` | implemented | Task types as manifest data; Task Manager stays in Kibana and calls the plugin back to run each attempt; host calls to schedule and remove |
| `telemetry` | implemented | EBT event types as manifest data and a host call to report events. Usage collectors and counters are not covered |
| `featureFlags` | implemented | Declared flags, evaluated by Kibana; a host call to read and the `featureFlags.changed` event |
| `contract` | implemented | Compatibility layer for plugins with setup/start contracts used by other Kibana plugins: methods the Kibana shell forwards to the plugin, events the plugin emits to the shell |
| `uiSettings` | planned | Advanced settings declarations and reads |
| `features.privileges` | planned | Feature and privilege declarations |
| `agentic.extensions` | planned | Agent Builder tools, skills, attachments; workflow steps |
| `capabilities` | planned | Capability providers and switchers |
| `spaces` | planned | Active space and space metadata |
| `security.authz` | planned | Privilege checks |
| `actions.connectorTypes` | planned | Connector type declarations and execution |
| `alerting.ruleTypes` | planned | Rule type declarations and executor services |
| `encryptedSavedObjects` | planned | Encrypted type declarations and decrypting client |

Implicit modules (`logging`, `config`) are available to every plugin without a `needs` entry. Planned entries reserve the name. Their interfaces are not defined yet. Each entry also records how it crosses the boundary (`manifest`, `callback`, `host_call`, `local_lib`, `direct_es`).

## Manifest

```json
{
  "id": "grokdebugger",
  "version": "1.0.0",
  "protocol": 1,
  "needs": { "http.routes": "1.0", "elasticsearch": "1.0", "licensing": "1.0" },
  "contributes": {
    "routes": [
      {
        "id": "simulate",
        "method": "post",
        "path": "/api/grokdebugger/simulate",
        "security": { "authz": { "enabled": false, "reason": "Relies on es client for authorization" } }
      }
    ]
  }
}
```

- `needs` maps a module name to the version the plugin was built against.
- `permissions` lists privileged capabilities: `elasticsearch.internalUser` and `savedObjects.internalUser`. Leave it out unless the plugin needs it (grokdebugger does not).
- `events` lists host events the plugin wants (`licensing.changed`, `featureFlags.changed`).
- Each contribution kind, permission and event type is owned by a module, and that module must be in `needs`.
- Route `security` is required and uses core's shape. Disabling authz requires a reason. Route ids are unique, and so are method and path pairs.
- `schemas` on a route are documentation. The plugin validates its own input, so 400 responses match what core would produce.
- `savedObjectTypes`, `tasks`, `telemetryEvents`, `featureFlags`, `contractMethods` and `contractEvents` are registration as data. See "Modules for stateful plugins" below.
- `extensions.contributes` is reserved for contributions to other plugins' extension points. It is specified and not implemented.

`validateManifest` interprets `spec/manifest.schema.json` itself (a small interpreter of the keywords the schema uses; it throws on any other keyword), then applies the cross-field rules. The host refuses an invalid manifest at registration and logs why. Names in `needs` that the host does not know are not a validation error: negotiation reports them as missing, so a newer plugin gets a clear `incompatible` answer from an older Kibana.

## Wire protocol

Protocol version 1 is HTTP with JSON bodies in both directions. Module operations live at `/v1/<module>@<major>/<operation>`. The full contract, including limits, deadlines, header allowlists and the status table, is in the 2 OpenAPI documents.

Host API, served by Kibana on a separate loopback listener (every call needs the secret and a scope token):

| Operation | Method and path | Scope |
| --- | --- | --- |
| `host_getDescriptor` | `GET /v1/host` | any |
| `logging_v1_write` | `POST /v1/logging@1/write` | any |
| `elasticsearch_v1_request` | `POST /v1/elasticsearch@1/request` | any; `as: currentUser` needs a request scope, `as: internalUser` needs the permission |
| `licensing_v1_getLicense` | `POST /v1/licensing@1/getLicense` | any |
| `identity_v1_getCurrentUser` | `POST /v1/identity@1/getCurrentUser` | request |
| `savedObjects_client_v1_<op>` | `POST /v1/savedObjects.client@1/<op>` for get, bulkGet, create, bulkCreate, update, bulkUpdate, delete, bulkDelete, find, openPointInTime, closePointInTime | any; `as: currentUser` needs a request scope, `as: internalUser` needs the permission |
| `tasks_v1_ensureScheduled` | `POST /v1/tasks@1/ensureScheduled` | any; `credentials: request` needs a request scope |
| `tasks_v1_removeIfExists` | `POST /v1/tasks@1/removeIfExists` | any |
| `tasks_v1_runSoon` | `POST /v1/tasks@1/runSoon` | any |
| `telemetry_v1_reportEvent` | `POST /v1/telemetry@1/reportEvent` | any |
| `featureFlags_v1_getValue` | `POST /v1/featureFlags@1/getValue` | any |
| `contract_v1_emit` | `POST /v1/contract@1/emit` | any |

Plugin API, served by the plugin process (every call except health needs the secret):

| Operation | Method and path | Envelope |
| --- | --- | --- |
| `plugin_getHealth` | `GET /v1/health` | none, unauthenticated |
| `plugin_getManifest` | `GET /v1/manifest` | none |
| `plugin_init` | `POST /v1/init` | none (negotiation and config) |
| `plugin_start` | `POST /v1/start` | background scope |
| `plugin_stop` | `POST /v1/stop` | background scope |
| `plugin_deliverEvents` | `POST /v1/events` | background scope |
| `http_routes_v1_invoke` | `POST /v1/http.routes@1/invoke` | request scope |
| `tasks_v1_run` | `POST /v1/tasks@1/run` | background scope with `scope.task` |
| `contract_v1_invoke` | `POST /v1/contract@1/invoke` | request or background scope, per the method's declaration |

Lifecycle, for every Kibana that connects: health, manifest check, init, start, then callbacks, and stop when that Kibana stops. Init is safe to repeat (reconnects, Kibana restarts, several Kibanas sharing 1 plugin process). The plugin runs its own setup once, at the first init, and refuses a later init with a different config.

Every scoped callback body carries 2 parts. `host` says where to call back (`url`, `protocol`), so the plugin keeps no host address between callbacks. `scope` carries the scope `id` (for logs), the opaque `token`, `kind`, `deadline`, `principal`, `space`, `requestId`, `locale`, the license snapshot and Elasticsearch access.

Errors use 1 envelope everywhere, `{"error":{"code","message","statusCode?","details?"}}`. Elasticsearch responses are data: any HTTP response from Elasticsearch comes back as `200` with `{statusCode, headers, body}`. The Node runtime wraps this in the official `@elastic/elasticsearch` client, so plugin code sees the usual `ResponseError`.

## Modules for stateful plugins

These modules let a plugin with saved objects, a background task, telemetry and flags run out of process. All registration is manifest data; Kibana registers it at setup, before any plugin process is ready, so saved object migrations and task definitions never wait for a child.

**savedObjects.types.** Each type declares `name`, `namespaceType`, `hidden`, `mappings`, `management.importableAndExportable` and `modelVersions`. A model version may only contain `mappings_addition`, `mappings_deprecation` and `data_removal` changes, plus an attribute schema (a small JSON Schema subset). Kibana turns the schema into the `create` schema and a forward compatibility schema that drops unknown attributes. Anything that needs a function (`data_backfill`, `unsafe_transform`, migrations, hooks, `management` callbacks such as `getTitle`) is out of scope and fails validation. A plugin that needs one keeps that type in a Kibana shell.

**savedObjects.client.** Every operation takes `as`. `currentUser` uses Kibana's scoped client for the request scope's user, with the plugin's own hidden types included, so the security extension applies the user's privileges. `internalUser` needs `savedObjects.internalUser` and uses an internal repository built for the plugin's own types only; any other type is `403 forbidden`. Saved objects outcomes (not found, conflict, forbidden by the security extension) are data: `200` with `{ error: { code, statusCode, error, message } }`. Kuery node trees and `createPointInTimeFinder` do not cross; the Node runtime builds a finder from `openPointInTime`, `find` and `closePointInTime`.

**tasks.** Task Manager stays in Kibana. Each declared task type becomes a Task Manager definition whose runner waits until the plugin is ready, opens a background scope with `scope.task`, calls `tasks_v1_run`, and returns `{ state, runAt }`. Task Manager's cancellation (the type's `timeout`) closes the scope, which aborts the callback and any host call in flight. A failed attempt is retried by Task Manager up to `maxAttempts`. `tasks_v1_ensureScheduled` with `credentials: request` (request scope only) asks Task Manager to create an API key for that user; runs of that task get `as: taskUser` in `elasticsearch` 1.1. The plugin only schedules, runs and removes its own task types.

**telemetry.** EBT event types (`eventType`, `schema`) are registered with Kibana's analytics client at setup. `telemetry_v1_reportEvent` refuses undeclared event types.

**featureFlags.** Flags are declared with `key`, `type` and `fallback`, so Kibana evaluates them with the declared fallback. `featureFlags_v1_getValue` reads 1 flag. A plugin that subscribes to `featureFlags.changed` gets an event whenever Kibana's flag observable emits a new value. Events are best effort: read the value at start and treat events as updates.

**contract.** Some plugins expose a setup/start contract that other Kibana plugins call with a `KibanaRequest`. Those consumers stay in Kibana, so the plugin keeps a thin Kibana shell that implements the same TypeScript contract. Shell methods call `contract_v1_invoke` with JSON `args`. A method declared `scope: request` runs in a request scope opened from the consumer's `KibanaRequest` (that user's permissions); `scope: background` runs with no user. Events the plugin emits with `contract_v1_emit` are delivered to the shell, which the host awaits, so listeners in Kibana have run when the call returns. This is a migration aid. The target is for consumers to call the plugin through its routes or through Extensions.

## Versioning

There are 3 independent version numbers.

- **Protocol** (`1`, an integer) covers transport, authentication, lifecycle and the envelope. It changes rarely.
- **Module versions** (`"<major>.<minor>"`) cover each module's operations and types. A minor adds things (an operation, an optional field). A major breaks them, and its operations get new paths (`/v1/elasticsearch@2/...`). A host may serve several majors of a module side by side, e.g. `elasticsearch: ["2.0", "1.3"]`.
- **Plugin version** is the plugin's own semver, checked for equality between the registered manifest and the running process.

A need is satisfied by a served version with the same major and an equal or higher minor: a plugin built against `elasticsearch@1.2` runs on a host serving `1.3`, and does not run on a host serving only `1.1` or `2.0`. `negotiate(manifest, hostDescriptor)` checks the protocol and every need, and returns the version used for each module or all the reasons it failed. On a mismatch the host logs the reasons once, answers the plugin's routes with `503` and an `incompatible` envelope, and Kibana keeps running. The plugin repeats the check at init.

This is what lets a plugin process ship on its own schedule: it declares the versions it was built against, and any Kibana that serves those majors at those minors or later can run it.

## Security model

Kibana is the only ingress and the only authentication authority. End users reach plugin code only through routes Kibana registered from the manifest, after Kibana authenticated them and checked the route's `security`.

Credentials:
- Each plugin has a shared secret of at least 32 characters (Kibana generates 32 random bytes for processes it spawns; an operator sets it for `url` and `remotes`). It is the bearer credential in both directions: `authorization: Bearer <secret>`.
- Each callback gets a scope token: 32 random bytes, base64url, opaque, held only in Kibana's scope table. It is not signed and carries no claims; the caller information travels as plain JSON in the envelope. The plugin sends it back in `kbn-sdk-scope` on host calls.
- A host call needs both: the scope token must name an open scope Kibana opened for the plugin whose secret is presented. All comparisons are constant time, and every failure has the same message. Authentication happens before any body is read.

Authority:
- There are only 2 kinds of scope. A request scope belongs to 1 end user request (or, for `contract` methods, to the consumer plugin's `KibanaRequest`). A background scope is used for lifecycle, event and task callbacks and has no user, so `asCurrentUser` and identity are `not_available` there. A task scope may carry the task's API key credential, usable only through `as: taskUser`.
- A scope lives exactly as long as its callback, capped by a deadline (the route's `idleSocket` timeout, otherwise `callbackTimeout`, at most `maxScopeLifetime`). Afterwards its token gives `scope_closed`, and in-flight host calls for it are aborted.
- There is no unscoped host call. Outside a callback the plugin cannot reach Kibana.
- `needs` is enforced on every call, and `elasticsearch.internalUser` and `savedObjects.internalUser` are checked on every internal user call. For `remotes` (plugins with no Kibana plugin shell) the operator must also allow the permission in `kibana.yml`.

What the plugin never sees: the `KibanaRequest`, cookies, `authorization` and other credential headers (only an allowlist of request headers is forwarded), and Elasticsearch credentials. The host attaches the end user's credentials to Elasticsearch calls itself. Response headers from the plugin are allowlisted too, and `location` must stay on the same Kibana.

Limits of this model, by design for the PoC:
- Internal user access is proxied as Kibana's own internal user (kibana_system). That is PoC-grade. The target is a restricted credential owned by the plugin (an API key with the plugin's declared privileges), which would also enable `direct` Elasticsearch access.
- A `child_process` plugin runs as the same OS user as Kibana with an allowlisted environment. It is a fault, resource and API boundary. It is not a sandbox against hostile code, which could read Kibana's files.
- Whoever holds a plugin's secret can impersonate Kibana to that plugin and act as that plugin toward Kibana within open scopes. The secret goes to the plugin endpoint, so `url` placement over plain http is accepted only on loopback. There is no rotation and no mTLS yet.

## Implementing a plugin in another language

Everything needed is in `spec/` and this README. A conforming plugin:

1. Ships a manifest that validates against `spec/manifest.schema.json` and the cross-field rules above (`spec/examples/` has valid and invalid cases).
2. Reads `KBN_SDK_SECRET` (refuse to start if it is shorter than 32 characters), `KBN_SDK_LISTEN_HOST` (default `127.0.0.1`) and `KBN_SDK_LISTEN_PORT` (default `0`). If `KBN_SDK_PARENT_WATCH=stdin`, exits when stdin reaches end of file.
3. Listens, then prints `{"type":"ready","pluginId":"<id>","protocol":1,"port":<port>}` as 1 line on stdout. Logs are further stdout lines `{"type":"log","@timestamp":"...","level":"info","message":"..."}` (or `logging_v1_write` when nobody reads stdout).
4. Serves `spec/plugin.openapi.yaml`:
   - `GET /v1/health` without credentials.
   - Everything else only after comparing `authorization: Bearer <secret>` with its secret in constant time, before reading the body. Failure: `401` with `{"error":{"code":"unauthorized","message":"unauthorized","statusCode":401}}`.
   - `POST /v1/init`: check `pluginId`, `protocol` and that every served module version satisfies the need; store config; run setup once; answer `{"ok":true}`. A repeated init with the same config is a no-op; a different config is `incompatible`.
   - `POST /v1/start`, `/v1/stop`, `/v1/events`: background scope callbacks; answer `{"ok":true}`. Start must be idempotent.
   - `POST /v1/http.routes@1/invoke`: look up `routeId` (as an own key, never through a prototype), validate the input, run the handler, answer `{"response":{"statusCode":...,"body":...,"headers":...}}`. A validation failure is a normal `400` response with `{"message":"[request body.<field>]: <reason>"}`.
5. While serving a callback, calls `spec/host.openapi.yaml` at `host.url` from that callback's envelope, with `authorization: Bearer <secret>` and `kbn-sdk-scope: <scope.token>`. It stops using the token when the callback returns, aborts work at `scope.deadline`, and aborts when Kibana closes the HTTP connection.
6. Treats every non-2xx response as an `ErrorEnvelope` and switches on `code`, never on `message`.

Run it under Kibana with `platformSdkHost.remotes` (manifest on disk, `url`, `secret`, optionally `allowPermissions`), or give it a Kibana plugin shell and use `placement.<id>: { url, secret }`. Routes of a remote must be under `/api/<id>` or `/internal/<id>`.

## Relationship to remotable and Extensions

The remotable work defines how Kibana code can run behind a boundary, with tokens, `needs`, `bind`, leases, scopes and `in_process`, `worker_thread` and `child_process` backends. We reuse that vocabulary on purpose. `RemoteToken` identifies modules, `needs` is the manifest's dependency list, and a scope is a lease that is acquired, used and released. The host's placements (`in_process`, `child_process`, `url`) follow remotable's backends.

This package explores 1 more backend, an `http` boundary, and adds what that boundary needs: a language-neutral spec, versioning per module, negotiation and a handshake. Our intent is for this to feed into remotable and Extensions. Where they already settle a question, they take precedence.

## What is PoC-grade

- Only the 12 implemented modules have interfaces. The 9 planned modules are names.
- `as: taskUser` has no secondary authentication and no cross-project search routing (`projectRouting`). Saved object types with function-based migrations, hooks or management callbacks cannot be declared.
- Bodies are JSON only. Streaming, file uploads and binary bodies are not supported.
- Internal user access is proxied as kibana_system (see the security model). `direct` Elasticsearch access is specified in the types and not implemented.
- The shared secret is the only long-lived key. There is no rotation and no mTLS.
- Translations are not loaded in plugin processes. The locale reaches them in every envelope (`scope.locale`), so a plugin can choose its own message catalog; messages from the Node runtime are English.
- Remote plugin config is passed through without schema validation.
- Events are best effort and at most once. `licensing.changed` and `featureFlags.changed` exist.
