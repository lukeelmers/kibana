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
| `spec/examples/valid`, `invalid`, `invalid_semantic` | Manifests, used by the tests on both validators |
| `spec/examples/wire/<operation_id>.json` | 1 request and response per operation of both documents, plus error examples (illustrative messages) |
| `spec/examples/validation/` | Route validation fixtures: schema, cases, expected verdict and 400 shape |
| `scripts/check_spec.js` | Validates the OpenAPI documents (swagger-parser), manifests, wire examples and validation fixtures (Ajv) |
| `scripts/check_manifest_compat.js` | Saved object compatibility check between 2 releases of a manifest, for a plugin's CI |
| `scripts/check_plugin.mjs` | Conformance kit: checks a running plugin service against the protocol rules that matter across versions (Node only, no dependencies) |
| `src/catalog.ts` | Module catalog, with the permissions and event types each module owns |
| `src/manifest.ts` | Manifest type, `validateManifest` (the JSON Schema plus cross-field rules R1 to R9), `canonicalJson` (the manifest identity) and the rolling upgrade rule R10 |
| `src/naming.ts` | The naming rule for names in Kibana-wide registries |
| `src/features.ts` | Fields and operations added by module minors, and the minor each needs |
| `src/json_schema.ts` | Interpreters for host-validated route schemas and EBT schemas (no code generation) |
| `src/compat.ts` | `checkManifestCompatibility` for saved object types |
| `src/negotiate.ts`, `src/versions.ts` | Version negotiation |
| `src/protocol.ts` | Operation tables, envelopes, headers, readiness line, environment variables |
| `src/errors.ts` | Error codes, statuses and envelope |
| `src/modules/*.ts` | Per-module types and header allowlists |

Tests: `src/*.test.ts` (unit) check the TS bindings against the documents. `integration_tests/spec.test.ts` runs `scripts/check_spec.js` in a plain Node process (Kibana's Jest setup forbids the code generation Ajv and swagger-parser use) and checks that both OpenAPI documents are valid, that Ajv and `validateManifest` agree on every manifest example, that every operation has a wire example matching its schemas, and that Ajv, the fixtures and Kibana's route validator agree on every validation case.

## Module catalog

A module has a dotted name and versions of the form `"<major>.<minor>"`. Modules version independently. Adding a module or a version does not change the protocol version. Each module is identified by a remotable `RemoteToken` with owner `core`.

| Module | Status | Surface |
| --- | --- | --- |
| `logging` | implemented, implicit | Structured logger in the plugin; records are re-logged by Kibana under the plugin's logger |
| `config` | implemented, implicit | Plugin configuration delivered at init |
| `http.routes` | implemented (1.1) | Routes declared in the manifest, served by callback; (1.1) optional validation by Kibana (`hostValidation`) |
| `elasticsearch` | implemented (1.2) | Requests as the current user, as the internal user with the `elasticsearch.internalUser` permission, (1.1) as the task's user in a task run, (1.2) with cross-project routing (`projectRouting`) and secondary authentication (`secondaryAuth`) |
| `licensing` | implemented | License snapshot in each request scope, a host call, and the `licensing.changed` event |
| `identity` | implemented | Current user of a request scope |
| `savedObjects.types` | implemented | Saved object types as manifest data (declarative model versions only), registered by Kibana at setup |
| `savedObjects.client` | implemented (1.1) | Saved objects CRUD, bulk, find and point in time as the current user or as an internal repository (`savedObjects.internalUser`), both confined to the plugin's own types; (1.1) other types declared in `savedObjectTypeAccess` |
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

- `protocol` is the wire protocol version the plugin speaks (an integer, `1`). Negotiation reads it before anything else in the manifest, so a manifest of a later protocol gets a clear `incompatible` answer rather than schema errors.
- `needs` maps a module name to the version the plugin was built against.
- `permissions` lists privileged capabilities. Leave it out unless the plugin needs it (grokdebugger does not):

  | Permission | Module | Grants |
  | --- | --- | --- |
  | `elasticsearch.internalUser` | elasticsearch | `as: internalUser`, and `secondaryAuth` (1.2) |
  | `elasticsearch.security` | elasticsearch (1.2) | the restricted endpoint families (see the security model), with any `as` |
  | `savedObjects.internalUser` | savedObjects.client | `as: internalUser` (own types only) |
  | `savedObjects.readTypes` | savedObjects.client (1.1) | reading the types in `savedObjectTypeAccess.read` as the current user |
  | `savedObjects.writeTypes` | savedObjects.client (1.1) | every operation on the types in `savedObjectTypeAccess.write` as the current user |
  | `tasks.userCredentials` | tasks | `credentials: request` (an API key for the end user, kept by Task Manager) |

  For `platformSdkHost.remotes` the operator must also list the permission in `allowPermissions`; for a placement with `manifestPath` (a separately shipped release), in the placement's `allowPermissions`, or, when that is not set, in the permissions of the manifest bundled with Kibana. A manifest that asks for a permission outside that list is refused.
- `events` lists host events the plugin wants (`licensing.changed`, `featureFlags.changed`).
- Each contribution kind, permission and event type is owned by a module, and that module must be in `needs`.
- Route `security` is required and uses core's shape. Disabling authz requires a reason. Route ids are unique, and so are method and path pairs.
- `schemas` on a route are documentation unless the route sets `hostValidation: true` (http.routes 1.1). Then Kibana validates params, query and body before calling the plugin and answers `400 { statusCode, error: "Bad Request", message }` itself, the same for every runtime. Host-validated schemas use the keywords `type`, `properties`, `required`, `additionalProperties`, `propertyNames`, `items`, `minItems`, `maxItems`, `uniqueItems`, `minLength`, `maxLength`, `pattern`, `enum`, `const`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `oneOf`, `anyOf` (plus annotations). Without it, the plugin validates and answers a normal `400` response. The status and shape are the contract. The message wording is not (Kibana's style is `[request body.<field>]: <reason>`); `spec/examples/validation` has fixtures.
- `savedObjectTypes`, `tasks`, `telemetryEvents`, `featureFlags`, `contractMethods` and `contractEvents` are registration as data. See "Modules for stateful plugins" below.
- `extensions.contributes` is reserved for contributions to other plugins' extension points. It is specified and not implemented.
- Fields whose name starts with `x-` are allowed at the top level and in `contributes`, and ignored by Kibana (vendor or tooling data). Any other unknown field is invalid: see "Forward compatibility".
- Length caps (counted in Unicode code points): `id` 64, saved object type names 100, task types, EBT event types, route ids and contract names 128, feature flag keys 256.
- A task type may declare `stateSchemaVersion` (an integer from 1): see tasks.

`validateManifest` interprets `spec/manifest.schema.json` itself (a small interpreter of the keywords the schema uses; it throws on any other keyword), then applies the cross-field rules:

| Rule | Checks |
| --- | --- |
| R1 | every contribution kind, event type and permission has its owning module in `needs` |
| R2 | names are unique within their kind (route ids, method and path pairs, types, event types, flags, contract names) |
| R3 | task types start with `<id>:`; a task `timeout` is at most 1h |
| R4 | saved object types: consecutive model versions, mapping limits (100 fields, depth 5), added fields are mapped |
| R5 | a feature flag fallback has the flag's type |
| R6 | EBT schemas are in the analytics client's format |
| R7 | a field added by a module minor (e.g. `hostValidation`, `savedObjectTypeAccess`) needs that minor in `needs` |
| R8 | host-validated route schemas use only the supported keywords |
| R9 | `savedObjectTypeAccess.read`/`write` and `savedObjects.readTypes`/`writeTypes` go together; no own types listed |
| R10 | rolling upgrade (`checkRollingUpgradeRules`): model version N may only require an attribute that model version N-1 already declares in `schemas.attributes.properties` (add it as optional first, require it 1 model version later). Model version 1 is exempt. An error for remotes and `manifestPath` releases, a warning for manifests bundled with Kibana |

**Admission.** The host checks each manifest before it registers anything of it, in this order: the protocol (a manifest of another protocol is refused with that reason alone, since the host cannot read it), then the schema and the cross-field rules (a structurally invalid manifest is refused with those problems), then `needs`, collisions with other SDK plugins (id, saved object type, task type, EBT event type, feature flag key), R10, the naming rule, and for manifests Kibana does not ship, route ownership and permissions. All problems found are reported at once. A manifest refused for any reason registers nothing: no saved object types, tasks, EBT event types or routes. The reasons are logged once, the plugin's routes answer `503 incompatible` with `details.reason: "invalid_manifest"` (or `"incompatible"` when negotiation failed) where the host can register a placeholder safely (see below), and Kibana keeps running. Refused manifests are listed by the introspection route (see "Operating SDK plugins").

How strict admission is depends on where the manifest comes from:

| Source | Trust | Naming, R10, routes outside `/api/<id>` and `/internal/<id>` | Permissions |
| --- | --- | --- | --- |
| bundled with Kibana (`registerPlugin({ bundled })`) | reviewed with Kibana | warnings | as declared |
| a placement's `manifestPath` (separately shipped release of a plugin with a shell) | untrusted | errors, except what the bundled manifest already has (names, method and path pairs, R10 problems) | within the placement's `allowPermissions`, or the bundled manifest's permissions when that is not set |
| `platformSdkHost.remotes` | untrusted | errors | within `allowPermissions` |

Routes are registered when the host starts, after every plugin's setup. Each route is first claimed in a never-listening hapi server seeded with the routes already on the plugin shells' routers and the host's router, so it fails exactly where Kibana's HTTP server would. A route that collides refuses its plugin (the reason names the other route) instead of stopping Kibana's start. Manifests claim paths by trust: bundled first, then `manifestPath` releases, then remotes, so an untrusted manifest never takes a path from a more trusted one, whatever the registration order. Placeholders for refused plugins go through the same check, and are only registered under the plugin's own prefixes or at paths of the manifest bundled with Kibana; a placeholder that would collide is skipped, so that path answers `404`. Kibana cannot see routes on routers it did not create, so a remote whose id equals a Kibana plugin's id can still collide under `/api/<id>`.

A registration that Kibana itself refuses (e.g. a saved object type a Kibana plugin already registered) disables that plugin the same way. Not registering a refused plugin's saved object types has a consequence for upgrades: documents of a type no plugin registers are unknown to core's migration, and core stops a migration over unknown types unless `migrations.discardUnknownObjects` lists them. Fix the manifest before upgrading Kibana.

**Naming rule.** Names in Kibana-wide registries (saved object types, EBT event types, feature flag keys, task ids) must be in the plugin's namespace: equal to 1 of its prefixes, or a prefix followed by `:`, `-`, `_` or `.`. The prefixes of `nightshiftSources` are `nightshiftSources`, `nightshift-sources`, `nightshift_sources` and `nightshiftsources`. Kibana refuses other names for remotes and `manifestPath` releases (a release may keep a name its bundled manifest already has); manifests bundled with Kibana may keep older names, and the host logs them. Names in `needs` that the host does not know are not a validation error: negotiation reports them as missing, so a newer plugin gets a clear `incompatible` answer from an older Kibana.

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

Every scoped callback body carries 2 parts. `host` says where to call back (`url`, `protocol`) and which Kibana sent it (`instanceId`), so the plugin keeps no host address between callbacks and keeps per-Kibana state (negotiated modules, `dev`, log level) by `instanceId`. `scope` carries the scope `id` (for logs), the opaque `token`, `kind`, `deadline`, `principal`, `space`, `requestId`, `locale`, the license snapshot and Elasticsearch access.

Transport rules, both directions:
- Clients keep connections alive (bounded pools) and never follow redirects; a 3xx is an error.
- Kibana caps plugin responses at 16 MiB. The invoke request body may be the route's `maxBytes` (default 1 MiB) plus 1 MiB of envelope; init may carry config of the same size.
- Bodies are I-JSON (RFC 7493): numbers within IEEE 754 double precision (send 64-bit integers as strings), no duplicate keys. Kibana re-serializes responses, so `3.0` becomes `3`. Member order is kept as sent, except that JavaScript moves integer-like keys first; runtimes should keep the order of their maps.
- `scope.deadline` is epoch milliseconds, so clocks must be synchronized (NTP) when the plugin runs on another host. A runtime answers `504 timeout` without running the handler when the deadline has passed, and checks it again before each host call.
- Delivery. A call counts as not delivered only when it failed before any byte of the request was written to a connected socket. Once a byte was written the receiver may be running it: Kibana re-sends only the idempotent operations (health, manifest, init, start) and never a route invoke, task run, contract invoke, event delivery or stop. To keep that rare, Kibana closes a kept-alive socket that was idle for 4 s instead of reusing it, so a plugin server must keep idle connections open for at least 5 s (Node's default keep-alive timeout).
- Servers should bound the time to read a request body, and must not put a whole-request deadline on callbacks: a route may legitimately run until its `scope.deadline` (up to `maxScopeLifetime`).
- Strings are UTF-8. Kibana forwards strings as JSON gave them, which can include lone surrogates (`"\ud800"`), although I-JSON forbids them; a runtime should replace them with U+FFFD or refuse the request with `400`.

Error mapping on the plugin side: a handler failure is `500 internal_error`. `timeout` and `aborted` only at the deadline or on disconnect. `unavailable` is reserved for "not initialized": a scoped callback from a Kibana (`host.instanceId`) that has not called init on this process answers `503 unavailable`, even when another Kibana did, and Kibana reconnects (health, manifest, init, start) when it sees one, so a plugin must never pass a failed host call's `unavailable` through (the Node runtime turns one that escapes a handler into `500 internal_error` with `details.cause: "unavailable"`). `incompatible` means negotiation failed.

Availability: after a plugin was ready once and its connection is lost, Kibana answers its routes at once with `503 unavailable` and `retry-after: 1` while it reconnects every second; it waits up to `requestReadyTimeout` only during the first start. Task runs in that window are rescheduled (see tasks).

Refusals: a process Kibana refuses at connect (another release than the manifest Kibana loaded, a failed negotiation at init) makes the plugin `incompatible`. Its routes answer `503 incompatible` with the reason in `details` and no `retry-after` (retrying soon does not help), and Kibana tries the connection again every `incompatibleRetryInterval` (30s): deploying the matching release recovers the plugin without restarting Kibana. The refusal is logged once per distinct reason. A ready `url` plugin is not supervised by Kibana, so Kibana probes it: health and the manifest hash every `urlProbeInterval` (30s), and again when a callback answers `unavailable`. A process swapped for another release is refused at the next probe; when the swap shows up as `unavailable` on a request, that request already gets `503 incompatible`. A `child_process` plugin that keeps refusing (another manifest, failed negotiation) is restarted with backoff (the retry interval, doubled per refusal, at most 10 times it) and given up after `maxRestarts`; its state then says so, and a crash loop is reported as such.

Errors use 1 envelope everywhere, `{"error":{"code","message","statusCode?","details?"}}`. Elasticsearch responses are data: any HTTP response from Elasticsearch comes back as `200` with `{statusCode, headers, body}`. The Node runtime wraps this in the official `@elastic/elasticsearch` client, so plugin code sees the usual `ResponseError`.

## Modules for stateful plugins

These modules let a plugin with saved objects, a background task, telemetry and flags run out of process. All registration is manifest data; Kibana registers it at setup, before any plugin process is ready, so saved object migrations and task definitions never wait for a child.

**savedObjects.types.** Each type declares `name`, `namespaceType`, `hidden`, `mappings`, `management.importableAndExportable` and `modelVersions`. A model version may only contain `mappings_addition`, `mappings_deprecation` and `data_removal` changes, plus an attribute schema (a small JSON Schema subset). Kibana turns the schema into the `create` schema and a forward compatibility schema that drops unknown attributes. Anything that needs a function (`data_backfill`, `unsafe_transform`, migrations, hooks, `management` callbacks such as `getTitle`) is out of scope and fails validation. A plugin that needs one keeps that type in a Kibana shell.

**savedObjects.client.** Every operation takes `as`. Note that `find` for a user without access to the type returns an empty `200` page (core's behavior), where get, create, update and delete return `403`: an empty page does not mean "no data". `currentUser` uses Kibana's scoped client for the request scope's user, so the security extension applies the user's privileges, and it is confined to the plugin's own types plus (1.1) the types in `savedObjectTypeAccess.read` (get, bulkGet, find, points in time) and `savedObjectTypeAccess.write` (every operation). Hidden types are included only when they are among those. `internalUser` needs `savedObjects.internalUser` and uses an internal repository built for the plugin's own types only. Any other type is `403 forbidden`, and so is closing or paging with a point in time the plugin did not open. Unknown request fields are `400`. Saved objects outcomes (not found, conflict, forbidden by the security extension) are data: `200` with `{ error: { code, statusCode, error, message } }`. Kuery node trees and `createPointInTimeFinder` do not cross; the Node runtime builds a finder from `openPointInTime`, `find` and `closePointInTime`.

**tasks.** Task Manager stays in Kibana. Each declared task type becomes a Task Manager definition whose runner waits until the plugin is ready, opens a background scope with `scope.task`, calls `tasks_v1_run`, and returns `{ state, runAt }`. Task Manager's cancellation (the type's `timeout`) closes the scope, which aborts the callback and any host call in flight. A failed attempt is retried by Task Manager up to `maxAttempts`. Runs are at least once: make them idempotent. The returned `state` is at most 1 MiB, and a declared `timeout` above the host's `maxScopeLifetime` is capped (logged).

Retry policy. When the plugin cannot be reached (not ready, reconnecting, or the call was never delivered), the attempt is rescheduled after `taskUnavailableRetryDelay` (1m) without consuming an attempt, the same way Task Manager treats its own credential retries. When the plugin is refused at connect (another release, failed negotiation), runs are rescheduled after `incompatibleRetryInterval` (30s), the interval at which Kibana retries the connection, so tasks resume as soon as routes do. When the plugin was refused at start, or the stored task state is newer than the declared version, runs are rescheduled after `taskIncompatibleRetryDelay` (5m). Neither uses an attempt. The rescheduling never re-validates the stored state, so a rollback guard keeps the newer state version across retries. Either condition is logged once per task type until it changes. Errors the plugin returns, and calls that may have reached it, consume an attempt.

Task state versions. A task type may declare `stateSchemaVersion: <n>`. Kibana stores the version with the state (Task Manager's `stateVersion`), passes the stored version to the run as `task.stateSchemaVersion`, and expects the run to return state at the declared version (`stateSchemaVersion` in the response; another value fails the run). The plugin migrates older state itself, so the schema Kibana registers accepts any object. A run whose stored state is newer than the declared version (a rollback) is not run: the state is kept and the run is rescheduled as incompatible until a release that declares that version is deployed. Without `stateSchemaVersion` nothing is versioned and the plugin owns compatibility.

`tasks_v1_ensureScheduled` with `credentials: request` (request scope only, `tasks.userCredentials` permission) asks Task Manager to create an API key for that user; runs of that task get `as: taskUser` in `elasticsearch` 1.1. The key keeps the user's privileges after the session ends, and after the user is deleted, until the task is removed or the key invalidated. That is Task Manager's own behavior, made explicit by the permission. Kibana logs each such scheduling to the plugin's `audit` logger.

Task ids live in the plugin's namespace. An id that starts with 1 of its prefixes is kept (unless another SDK plugin with a longer id owns it); any other id is stored as `<pluginId>:<id>`. Responses and runs carry the stored id, and passing it again maps to itself. No prefix is needed, existing ids keep working, and no plugin can claim or block another's ids. The plugin only schedules, runs and removes its own task types.

**Saved objects outside the repo.** Kibana's own CI checks saved object types in this repository (`node scripts/check_saved_objects`). For a remote, nothing in Kibana's CI sees the manifest, so:
- At admission the manifest must follow Kibana's 2-step rule for model versions (R10): add an optional attribute in 1 release, make it required only in a later one, so nodes still on the earlier release keep writing valid documents.
- At start the host compares each type with the mappings in Elasticsearch (`_meta.mappingVersions`). When the model version is the same, missing or retyped fields disable the plugin (`invalid_manifest`), and removed fields are a warning. An older model version in the index is a warning (core's migration did not apply the type yet). A newer one means a newer release migrated the index: the plugin is refused with a rollback message, because this release would drop the newer attributes on every partial update (core's forward compatibility schema strips unknown attributes). Rolling a plugin back across a model version is not supported.
- Rolling deploys. Kibana migrates saved objects once, at the first node's start, to the manifest that node loaded. Nodes that start later with an older manifest refuse the plugin (above); nodes already running keep serving with their older release until restarted. During that window an older node's partial update of a document written by the newer release drops the attributes it does not know. Keep that window short, and make new attributes optional until every node runs the new release.
- Several Kibanas must run the same manifest. The SDK does not coordinate them: the one that migrates first wins, and the others refuse the plugin until they run the same release. Roll out remote manifests like a Kibana upgrade.
- Documents of a type whose plugin is removed stay in the index, unreadable through the SDK. Removing a type is a breaking change: keep it declared, or delete the documents before removing it.
- Run `node scripts/check_manifest_compat.js <previous.json> <next.json>` in the plugin's CI. It applies Kibana's model version rules (consecutive versions, no mapping removals or type changes, additions mapped).

**telemetry.** EBT event types (`eventType`, `schema`) are registered with Kibana's analytics client at setup. `telemetry_v1_reportEvent` refuses undeclared event types and validates `data` against the declared schema in every build (the analytics client only validates in development), at most 64 KiB.

**featureFlags.** Flags are declared with `key`, `type` and `fallback`, so Kibana evaluates them with the declared fallback. `featureFlags_v1_getValue` reads 1 declared flag; any other key is `403 forbidden`. A plugin that subscribes to `featureFlags.changed` gets an event whenever Kibana's flag observable emits a new value. Events are best effort: read the value at start and treat events as updates.

**contract.** Some plugins expose a setup/start contract that other Kibana plugins call with a `KibanaRequest`. Those consumers stay in Kibana, so the plugin keeps a thin Kibana shell that implements the same TypeScript contract. Shell methods call `contract_v1_invoke` with JSON `args`. A method declared `scope: request` runs in a request scope opened from the consumer's `KibanaRequest` (that user's permissions); `scope: background` runs with no user. Events the plugin emits with `contract_v1_emit` are delivered to the shell, which the host awaits for at most 5 s (then `504 timeout`), so listeners in Kibana have run when the call returns. A method may document `schemas.args` and `schemas.result`; Kibana does not validate them. Shell calls always fail with a Boom error. An error the method threw with an HTTP status keeps it: the runtime sends it as `500 internal_error` with `details.status` (and `details.code` when the error had a string code), and the shell rethrows it with that status and message. A saved objects client error (`details.code` one of the saved objects codes, plus `details.object`) becomes core's decorated error, so `SavedObjectsErrorHelpers.isNotFoundError` and the like work for consumers. Any other failure carries the SDK status and `{ code, details }`. The shell declares the methods and events it forwards (`contract.methods`, `contract.events`); a manifest that lacks one is refused at setup. This is a migration aid. The target is for consumers to call the plugin through its routes or through Extensions.

## Versioning

There are 4 independent version numbers.

- **Protocol** (`1`, an integer) covers transport, authentication, lifecycle and the envelope. It changes rarely.
- **Module versions** (`"<major>.<minor>"`) cover each module's operations and types. A minor adds things (an operation, an optional field). A major breaks them, and its operations get new ids and paths (`elasticsearch_v2_request`, `/v1/elasticsearch@2/...`). A host may serve several majors of a module side by side, e.g. `elasticsearch: ["2.0", "1.3"]`.
- **Plugin version** is the plugin's own semver.
- **Manifest identity** is the hash of the manifest: `sha256:` and the lowercase hex SHA-256 of `canonicalJson(manifest)`, which is RFC 8785 (JCS). It identifies the manifest of a release; 2 builds that serve the same manifest have the same identity.

**Negotiation.** A need is satisfied by a served version with the same major and an equal or higher minor: a plugin built against `elasticsearch@1.2` runs on a host serving `1.3`, and does not run on a host serving only `1.1` or `2.0`. `negotiate(manifest, hostDescriptor)` checks the protocol and every need, and returns the version used for each module or all the reasons it failed. On a mismatch the host logs the reasons once, answers the plugin's routes with `503` and an `incompatible` envelope, and Kibana keeps running. The plugin repeats the check at init.

**Majors.** The host enforces the negotiated major on every call: a plugin that negotiated `savedObjects.client@1.1` gets `403 forbidden` for a `savedObjects_client_v2_*` operation, and the other way round. Operations of a major the host no longer serves are not routed at all (`404`), and a plugin that needs a dropped major is refused at negotiation. The Node runtime refuses such a call before sending it. A host implements a new major as an adapter over the previous one where it can, so both share 1 implementation (the host's test fixture `__fixtures__/notes_module.ts` shows the pattern).

**Forward compatibility.** The 2 sides evolve on their own schedules, so each document says how it treats what it does not know:

| Document | Rule |
| --- | --- |
| Callback envelopes and requests Kibana sends (`host`, `scope`, init, invoke, run) | lenient: a plugin ignores unknown fields |
| Responses a plugin returns | lenient: Kibana ignores unknown fields |
| Responses Kibana returns to host calls | lenient: a plugin ignores unknown fields |
| Host call bodies a plugin sends | strict: unknown fields are `400` (they would be silently ignored otherwise) |
| Manifests | strict, except fields starting with `x-`: unknown fields are invalid, so a newer manifest field is never silently dropped by an older Kibana. A plugin that uses a field of a module minor declares that minor (R7), and negotiation refuses it with a clear reason on an older Kibana |

**The artifact and its manifest.** The manifest ships with the plugin artifact and is read by Kibana at start:
- For a plugin bundled with the Kibana build (`in_process`, `child_process`, or `url`/`command` without `manifestPath`), from the bundled manifest file (`registerPlugin({ bundled: { manifestPath } })`).
- For a separately shipped artifact (`url` or `command` placement with `manifestPath`, and `remotes`), from that file, which comes with the artifact.

When Kibana connects, it compares the process's `GET /v1/manifest` with the manifest it loaded by hash (SHA-256 of the RFC 8785 canonical JSON, vectors in `spec/examples/canonical_json/vectors.json`): the same hash means the same manifest. It says nothing about the code, so 2 builds with the same manifest pass; the shared secret is what keeps other processes out. Another hash is `incompatible` (`details.reason: "manifest_mismatch"`, both hashes), retried every `incompatibleRetryInterval`. A new manifest is never hot: Kibana registers routes, saved object types, tasks and EBT events at setup, from data, so a new manifest needs a new release (artifact and manifest file together) and a Kibana restart. A process of a new release deployed before that restart is refused until Kibana restarts with its manifest. Node plugins write their manifest file with `node <entry> --print-manifest > manifest.json` at build time.

**The N-1 / N+1 rule (designed).** This is the rule Kibana's changes are meant to follow. For a plugin released against Kibana version N (built against the module versions N serves, conformance kit passing against N's spec):
- It runs on N+1 unchanged. Kibana N+1 serves every major N serves at the same or a higher minor; a major is dropped only after it was deprecated in at least 1 earlier minor line, and N+1's release notes say so.
- It runs on N-1 when every need's minor is served by N-1. To support N-1, build against N-1's module versions (the lowest line in the host matrix) and run the conformance kit against N-1's spec. Kibana N-1 refuses fields and operations of later minors (R7), with a reason naming the module.
- Saved object model versions and task state versions only go forward: a release that declares a lower model version than the cluster migrated to, or a lower task state version than stored, is refused rather than run.

Nothing enforces the deprecation window in code. It relies on review of changes to the catalog and the specs.

**What has been run (tested).** No Kibana release has shipped this SDK, so every data point is between commits of the PoC branch, days apart. Each is 1 run of 1 plugin:

| Case | Plugin process | Kibana | What was checked | Result |
| --- | --- | --- | --- | --- |
| older runtime, newer host | Node runtime of an earlier commit (`131525de73af`), nightshift | this branch at `d3a26242c07e`, manifest from `manifestPath` | routes, saved objects, contract, task run with state, grok | worked |
| newer runtime, older host | Node runtime of this round (after `d3a26242c07e`), grok, as a `url` service | unmodified host at `e9f8a0b1064c` (9 commits earlier, before manifest hashes, `manifestPath` and per-instance init) | simulate 200 with and without custom patterns, body validation 400, Elasticsearch error 400, process restart while Kibana runs (503 with `retry-after: 1`, then 200 after reconnect) | worked, no changes needed |
| newer runtime, Kibana base 1 month older | this branch, nightshift and grok | upstream 1 month older with this branch's SDK and host cherry-picked | same list as the first row | worked (this checks Kibana core skew; the host code was the same) |
| future plugins, current host | probe manifests needing protocol 2, a module major 2.0, a newer minor, unknown modules | this branch | negotiation | each refused with the module, needed and served versions; Kibana kept running |

Unit and integration tests cover negotiation, side by side majors (a fixture module with major 2 as an adapter over major 1), unknown envelope fields, manifest hash comparison, rollback refusal for task state, and the saved object drift check.

Not run: a Go plugin on an older host, a plugin with saved object types or tasks on an older host, any pair 2 or more Kibana minors apart, the deprecation and removal of a module major across Kibana lines, and a host matrix run of the conformance kit against an older spec folder.

What a release must record (next to the artifact):
- plugin id and version, and the manifest hash;
- `protocol` and `needs` (the module versions it was built against);
- per saved object type, the latest model version; per task type, `stateSchemaVersion`;
- the host matrix it was checked against (Kibana versions or spec revisions) and the conformance kit output for each;
- whether it introduces a required attribute or a new task state version (such a release cannot be rolled back).

Known limits:
- Manifest changes need a Kibana restart, so a plugin's release train is bound to Kibana restarts for anything that changes registration (routes, types, tasks, events, flags). Code-only releases with the same manifest deploy without one.
- Rollbacks across a saved object model version or a task state version are refused. The data stays; the older release does not run.
- 1 manifest per Kibana fleet: Kibanas running different releases of a plugin refuse each other's saved object migrations (see "Saved objects outside the repo").
- Kibana's own breaking changes outside the SDK (a removed Elasticsearch API, a privilege model change) reach plugins through the modules that expose them.

## Operating SDK plugins

Each SDK plugin has a state: `registered`, `refused` (the manifest was refused at setup), `starting`, `ready`, `reconnecting`, `incompatible` (refused at connect, retried), `failed` or `stopped`. It is reported:
- as the plugin's Kibana service status (shells call `core.status.set(handle.status$)`): `available` when ready, `degraded` otherwise, with the state and the reason in `meta`; the host plugin's own status summarizes all SDK plugins;
- by `GET /internal/platform_sdk/plugins` (superuser): per plugin the placement, the manifest Kibana loaded (source and hash), the state and since when, the last error, `needs` and the negotiated module versions; plus the manifests refused (unreadable, invalid, incompatible, colliding) with their problems and the error their routes answer. The manifest's file path appears only there and in Kibana's logs: end-user responses and `/api/status` do not carry it.

Quotas, per plugin and per Kibana: `platformSdkHost.hostApi.perPlugin` sets the defaults (`maxInFlight` 256, `ratePerSecond` 5000, `burst` 10000) and `platformSdkHost.hostApi.quotas.<pluginId>` overrides them for 1 plugin. Each plugin has its own bucket. A host call takes its in-flight slot before its body is read, so slow uploads count against the plugin that sends them. Connections are attributed to a plugin at their first authenticated request; a plugin holds at most `perPlugin.maxConnections` (128) of the listener's 512, and a request on a connection over that gets `429` and the connection is closed. Connections that never authenticate are not attributed to anyone, so a local process can still hold listener connections until the 10 s header timeout closes them.

## Security model

Kibana is the only ingress and the only authentication authority. End users reach plugin code only through routes Kibana registered from the manifest, after Kibana authenticated them and checked the route's `security`.

Credentials:
- Each plugin has a shared secret of at least 32 characters (Kibana generates 32 random bytes for processes it spawns; an operator sets it for `url` and `remotes`). It is the bearer credential in both directions: `authorization: Bearer <secret>`.
- Each callback gets a scope token: 32 random bytes, base64url, opaque, held only in Kibana's scope table. It is not signed and carries no claims; the caller information travels as plain JSON in the envelope. The plugin sends it back in `kbn-sdk-scope` on host calls.
- A host call needs both: the scope token must name an open scope Kibana opened for the plugin whose secret is presented. All comparisons are constant time, and every failure has the same message. Authentication happens before any body is read.

Authority:
- There are 3 kinds of scope. `scope.kind` names 2 of them; the third is a background scope with `scope.task.hasCredentials: true`.
  - A **request scope** belongs to 1 end user request (or, for `contract` methods, to the consumer plugin's `KibanaRequest`): `as: currentUser` acts as that user.
  - A **background scope** is used for lifecycle, events and tasks without credentials. It has no user, so `asCurrentUser` and identity are `not_available`.
  - A **task scope with a delegated user** is the background scope of a run whose task was scheduled with `credentials: request`. `as: taskUser` acts with the API key Task Manager keeps for the user who scheduled it.
- The envelope fields (`principal`, `space`, `task`, `kind`) are hints for the plugin. Authorization never comes from them: the host decides from its own scope table, looked up by the token.
- Scope ids are unique while open; a runtime refuses a duplicate with `400 bad_request`.
- A scope lives exactly as long as its callback, capped by a deadline (the route's `idleSocket` timeout, otherwise `callbackTimeout`, at most `maxScopeLifetime`). Afterwards its token gives `scope_closed`, and in-flight host calls for it are aborted.
- There is no unscoped host call. Outside a callback the plugin cannot reach Kibana.
- `needs` is enforced on every call, permissions on every call that needs one, and a field or operation of a module minor only for plugins that declare that minor (`403 forbidden`). For `remotes` (plugins with no Kibana plugin shell) the operator must also allow the permission in `kibana.yml`.
- Restricted Elasticsearch endpoints need `elasticsearch.security` with any `as`, because each one mints or reads credentials, changes who may do what, or can destroy or exfiltrate data beyond the plugin's own: `_security/**` and `_xpack/security/**` (except the self checks `_security/_authenticate`, `_security/user/_has_privileges` and `_security/user/_privileges`), `_snapshot/**` and `_slm/**`, writes to `_cluster/settings` and `_cluster/voting_config_exclusions`, writes to `_license`, `_nodes/**/reload_secure_settings` and `_nodes/**/shutdown`, `_fleet/secret/**` and `_connector/_secret/**`. Paths are matched decoded and case folded; `.` and `..` segments are `400`.
- Quotas: each plugin has its own budget of host calls in flight and calls per second (see "Operating SDK plugins" for the defaults and the per-plugin keys). Over quota is `429 rate_limited` with `retry-after`. Health and manifest probes from Kibana to the plugin use their own connections, so a flood of callbacks does not starve them.
- Kibana logs plugin records with the scope id it verified from the token (`platform_sdk.scope_id`); the id the plugin reported is kept as `reported_scope_id`, and the record's own time as `timestamp`.

What the plugin never sees: the `KibanaRequest`, cookies, `authorization` and other credential headers (only an allowlist of request headers is forwarded), and Elasticsearch credentials. The host attaches the end user's credentials to Elasticsearch calls itself. Response headers from the plugin are allowlisted too, and `location` must stay on the same Kibana.

Limits of this model, by design for the PoC:
- Internal user access is proxied as Kibana's own internal user (kibana_system). That is PoC-grade. The target is a restricted credential owned by the plugin (an API key with the plugin's declared privileges), which would also enable `direct` Elasticsearch access.
- A `child_process` plugin runs as the same OS user as Kibana with an allowlisted environment. It is a fault, resource and API boundary. It is not a sandbox against hostile code, which could read Kibana's files.
- The shared secret is how Kibana authenticates to the plugin. A plugin must not trust an envelope from a caller that did not present it. Whoever holds the secret can send forged envelopes (any `principal`, `space` or `task`) and act as that plugin toward Kibana within open scopes, but cannot open a scope: host calls with a forged envelope fail, because Kibana authorizes from its own scope table. The threat is a plugin that trusts envelope fields for its own decisions (e.g. trusting `principal.roles` without calling Kibana). Keep the secret as safe as a Kibana credential. The secret goes to the plugin endpoint, so `url` placement over plain http is accepted only on loopback. There is no rotation and no mTLS yet.
- `as: internalUser` (kibana_system) can still reach `.kibana*` indices directly. Only the restricted families above are refused.

## Implementing a plugin in another language

Everything needed is in `spec/` and this README. `spec/examples/wire` has a request and response for every operation. A conforming plugin:

1. Ships a manifest file with the artifact that validates against `spec/manifest.schema.json` and the cross-field rules above (`spec/examples/` has valid and invalid cases). Kibana is authoritative: a runtime may skip schema validation. Serve that same manifest from `GET /v1/manifest`: Kibana compares the 2 by hash of the RFC 8785 (JCS) canonical JSON (`spec/examples/canonical_json/vectors.json` has test vectors), so key order and whitespace do not matter, but every value does.
2. Reads `KBN_SDK_SECRET` (refuse to start if it is shorter than 32 characters), `KBN_SDK_LISTEN_HOST` (default `127.0.0.1`) and `KBN_SDK_LISTEN_PORT` (default `0`). If `KBN_SDK_PARENT_WATCH=stdin`, exits when stdin reaches end of file.
3. Listens, then prints `{"type":"ready","pluginId":"<id>","protocol":1,"port":<port>}` as 1 line on stdout. That line is the whole handshake for a spawned process, in any language: Kibana waits for it (`startupTimeout`), then checks health, the manifest, init and start. Logs: when `KBN_SDK_LOG_TRANSPORT=stdout` (Kibana spawned the process and reads stdout; init also says `stdoutCaptured: true`), write further stdout lines `{"type":"log","@timestamp":"...","level":"info","message":"..."}`. Otherwise (`url`, remotes) use `logging_v1_write` in a scope, and keep records logged outside a scope in a bounded queue for the next scope. With several Kibanas, keep records logged during 1 Kibana's init for a scope of that Kibana (`host.info.instanceId` in init, `host.instanceId` in envelopes). Never write anything else to stdout.
4. Serves `spec/plugin.openapi.yaml`:
   - `GET /v1/health` without credentials.
   - Everything else only after comparing `authorization: Bearer <secret>` with its secret in constant time, before reading the body. Failure: `401` with `{"error":{"code":"unauthorized","message":"unauthorized","statusCode":401}}`.
   - `authorization`: the scheme is case-insensitive (RFC 9110), followed by exactly 1 space; the value is compared as is, after HTTP's own trimming of surrounding whitespace.
   - `POST /v1/init`: check `pluginId` (a mismatch is `incompatible`), `protocol` and that every served module version satisfies the need; store config; run setup once; answer `{"ok":true}`. A repeated init with the same config is a no-op; a different config is `incompatible`. Health must answer while setup runs.
   - `POST /v1/start`, `/v1/stop`, `/v1/events`: background scope callbacks; answer `{"ok":true}`. Start must be idempotent.
   - `POST /v1/http.routes@1/invoke`: look up `routeId` (as an own key, never through a prototype), validate the input, run the handler, answer `{"response":{"statusCode":...,"body":...,"headers":...}}`. A validation failure is a normal `400` response with `{"message":"[request body.<field>]: <reason>"}`. With `hostValidation`, Kibana has already validated: do not keep a second validation layer, which would disagree on edge cases (JSON Schema `minLength`/`maxLength` count code points, `@kbn/config-schema` counts UTF-16 units). Host validation never fills `default` values: apply defaults in the handler.
   - `POST /v1/contract@1/invoke`: a method error with an HTTP status is `500 internal_error` with `details.status` (and `details.code`); the shell rethrows it with that status.
5. While serving a callback, calls `spec/host.openapi.yaml` at `host.url` from that callback's envelope, with `authorization: Bearer <secret>` and `kbn-sdk-scope: <scope.token>`. It stops using the token when the callback returns, aborts work at `scope.deadline`, and aborts when Kibana closes the HTTP connection.
6. Treats every non-2xx response as an `ErrorEnvelope` and switches on `code`, never on `message`. Retries only `unavailable`, `upstream_error` and `rate_limited` (after `retry-after`), and only while the scope is open. Ignores unknown fields in responses.
7. Calls only operations of the major it negotiated for each module (`host.modules` at init gives the versions).
8. Passes the conformance kit (below).

Placement, in `kibana.yml`:

```yaml
platformSdkHost:
  placement:
    grokdebugger: child_process          # Node entry of a plugin with a Kibana shell
    nightshiftSources:                   # a separately shipped release of a plugin with a shell
      url: "http://127.0.0.1:7001"
      secret: "<32+ chars>"
      manifestPath: /opt/plugins/nightshift/manifest.json   # the manifest of that release
    otherPlugin: { command: "/opt/plugins/other", args: ["--quiet"], manifestPath: /opt/plugins/other/manifest.json }
  remotes:                               # plugins with no Kibana shell
    - manifestPath: /opt/plugins/acme/manifest.json
      command: /opt/plugins/acme/acme    # or url + secret
      config: { region: eu }
      allowPermissions: [elasticsearch.internalUser]
```

Kibana spawns a `command` with its `args` and `cwd`, the environment allowlist and the SDK variables, and supervises it like a Node child (readiness line, health, restarts, stop). Routes of a remote must be under `/api/<id>` or `/internal/<id>`, and its registry names follow the naming rule. A `manifestPath` release follows the same rules, except for what the manifest bundled with Kibana already has; give it `allowPermissions` when its permissions differ from the bundled manifest's. The file is read once, at setup, and must be an absolute path: a missing or unreadable file, or a file for another plugin id, refuses the plugin, and a change while Kibana runs has no effect until a restart. Without `manifestPath`, a `url` or `command` placement must run the release bundled with this Kibana build.

CI for plugins in other languages: build the binary before the Scout or FTR run, and point the placement at it through a config override (the Go grokdebugger uses `command` with the path from an environment variable). The CI image needs that language's toolchain.

## Conformance kit

`scripts/check_plugin.mjs` checks a running plugin service against the protocol rules that matter across Kibana versions:
- the manifest: schema, cross-field rules and R10, as Kibana admits a manifest it does not ship (`scripts/validate_manifest.js`, which needs a bootstrapped Kibana checkout; without one the check fails unless `--skip-manifest-validation` says it was validated another way), and the kit's own canonical JSON against the RFC 8785 vectors;
- health, and the manifest hash the process serves;
- authentication: every operation of `plugin.openapi.yaml` except health, with a wrong and with no secret, must be `401`;
- negotiation as an older and a newer host would do it (another id, another protocol, a lower minor, higher minors with unknown fields, repeated init);
- callbacks: past deadline, envelopes with unknown fields, unknown route ids, and a callback from a Kibana instance that did not init the process (`503 unavailable`);
- routes: every declared route is invoked once with an empty request and a superuser principal; a 5xx fails unless `--allow-5xx` lists the route;
- host calls: the mock host answers with the spec's wire examples and checks each call's secret, scope token (one the kit issued) and module major (the negotiated one).

It needs Node 18+ and a copy of `spec/`, whatever the plugin's language, plus a Kibana checkout for the manifest check. It does not exercise tasks, contract methods, events, start and stop beyond authentication, the `stateSchemaVersion` handshake, or Kibana-side admission rules that depend on other plugins (collisions, the operator's permission allowlist).

```sh
KBN_SDK_SECRET="$SECRET" node check_plugin.mjs --url http://127.0.0.1:7001 \
  --manifest dist/manifest.json --spec kbn-platform-sdk/spec \
  [--skip-routes destructive_id] [--allow-5xx needs_real_data_id]
```

- In a plugin repository: start the built plugin with a test secret and run the kit against the release's manifest file, as a CI step after the build. Routes run with a superuser principal against the mock host, so list routes with side effects outside host calls in `--skip-routes`. The secret comes from `KBN_SDK_SECRET` (`--secret` also works, and is visible in `ps`). The kit's inits leave a `conformance-<pid>` instance in the plugin process: run it against a process no Kibana uses.
- Host matrix: run it once per Kibana line the release supports, with that line's `spec/` folder (from the matching Kibana tag) and `--host-version`. A failure against a line means the release does not support it.
- The host plugin's integration test `integration_tests/conformance.test.ts` runs the kit against the host's test plugin, and against a plain Node fixture (`__fixtures__/kit_fixture_plugin.js`) with 1 defect at a time (a route answering 500, callbacks without authentication, host calls without the scope token or with the wrong major, no per-instance init, an invalid manifest, an R10 break, no validator): the kit must fail each.

Porting notes:
- Elasticsearch responses with status 400 or more are data on the wire. The JS client turns them into `ResponseError`; other runtimes should do the same by convention, and build messages from `body.error.type` and `body.error.reason`. The `message` format is not normative.
- Callbacks may arrive concurrently and from several Kibanas; keep no per-call state outside the scope.
- A Go `net/http` server reads part of an unread body before closing; answering 401 before the body with `connection: close` is fine.

## Relationship to remotable and Extensions

The remotable work defines how Kibana code can run behind a boundary, with tokens, `needs`, `bind`, leases, scopes and `in_process`, `worker_thread` and `child_process` backends. We reuse that vocabulary on purpose. `RemoteToken` identifies modules, `needs` is the manifest's dependency list, and a scope is a lease that is acquired, used and released. The host's placements (`in_process`, `child_process`, `url`) follow remotable's backends.

This package explores 1 more backend, an `http` boundary, and adds what that boundary needs: a language-neutral spec, versioning per module, negotiation and a handshake. Our intent is for this to feed into remotable and Extensions. Where they already settle a question, they take precedence.

## What is PoC-grade

- Only the 12 implemented modules have interfaces. The 9 planned modules are names.
- Saved object types with function-based migrations, hooks or management callbacks cannot be declared. Collisions with saved object types of Kibana plugins that set up after the host are only caught when Kibana refuses the registration. Removed types are not checked at start.
- Quotas are per Kibana instance. The host API listener's 512 connections are shared, with at most 128 per plugin; connections that never authenticate are attributed to no plugin. Points in time are tracked in memory per Kibana.
- Kibana's plugin setup is synchronous, so a manifest is read from a file at start; Kibana cannot fetch it from the plugin process.
- A remote whose id equals a Kibana plugin id is not detected, and its routes can collide with routes Kibana cannot see (routers the host did not create). When that plugin is an SDK shell, the remote takes the id, because remotes register in the host's setup before any shell, and the shell's registration is ignored (logged). Kibana gives plugins no list of the other plugins at setup, so the host cannot reserve shell ids in advance.
- Bodies are JSON only. Streaming, file uploads and binary bodies are not supported.
- Internal user access is proxied as kibana_system (see the security model). `direct` Elasticsearch access is specified in the types and not implemented.
- The shared secret is the only long-lived key. There is no rotation and no mTLS.
- Translations are not loaded in plugin processes. The locale reaches them in every envelope (`scope.locale`), so a plugin can choose its own message catalog; messages from the Node runtime are English.
- Remote plugin config is passed through without schema validation.
- `scope.deadline` assumes synchronized clocks.
- Events are best effort and at most once. `licensing.changed` and `featureFlags.changed` exist.
