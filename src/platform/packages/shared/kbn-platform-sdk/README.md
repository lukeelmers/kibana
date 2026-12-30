# @kbn/platform-sdk

The platform SDK contract. It defines what a Kibana plugin may ask of the platform when its server code runs outside Kibana's process, in any language, and how the two sides talk.

This package is the source of truth for that contract. It holds the module catalog, the plugin manifest, the wire protocol (as OpenAPI and JSON Schema documents plus matching TypeScript types), version negotiation and the error envelope. It contains no runtime. The Node runtime lives in `@kbn/platform-sdk-node` and the Kibana side lives in the `platformSdkHost` plugin.

This is proof of concept code. See "What is PoC-grade" at the end.

## Rules

1. The package imports nothing from core, from plugins or from Node-only modules. It must load in any JavaScript runtime and read as a specification.
2. Every value that crosses the boundary is JSON. Functions, class instances, dates, buffers and streams are rejected.
3. A plugin declares what it uses. Each platform API belongs to exactly 1 catalog module, and a plugin may only call modules listed in its manifest `needs`.
4. Everything Kibana must know before the plugin starts is static data in the manifest. Routes, and later saved object types, settings, features and task types, are declared rather than registered imperatively.
5. The language-neutral documents in `spec/` are normative. The TypeScript types follow them, and `src/spec.test.ts` fails when the 2 drift apart.

## Layout

| Path | Contents |
| --- | --- |
| `spec/host.openapi.yaml` | API served by Kibana (the host) and called by plugins |
| `spec/plugin.openapi.yaml` | API served by a plugin process and called by the host |
| `spec/manifest.schema.json` | JSON Schema (draft 2020-12) for the plugin manifest |
| `spec/examples/` | Valid and invalid manifests used by the tests |
| `src/catalog.ts` | Module catalog |
| `src/manifest.ts` | Manifest type and `validateManifest` |
| `src/negotiate.ts` | Version negotiation |
| `src/protocol.ts` | Operation tables, token claims, readiness line, environment variables |
| `src/errors.ts` | Error codes and envelope |
| `src/define_plugin.ts` | `definePlugin` and the handler-facing types |
| `src/modules/*.ts` | Per-module types |

## Module catalog

A module has a dotted name and an integer major version. Modules version independently. Adding a module or a new major does not change the protocol version. Each module is identified by a remotable `RemoteToken` with owner `core`.

| Module | Status | Surface |
| --- | --- | --- |
| `logging` | implemented | Structured logger in the plugin; records are re-logged by Kibana under the plugin context |
| `config` | implemented | Plugin configuration delivered once at init |
| `http.routes` | implemented | Routes declared in the manifest, served by callback |
| `elasticsearch` | implemented | Requests as the current user or the internal user, proxied through Kibana |
| `licensing` | implemented | License snapshot in each request scope, plus an unscoped call |
| `identity` | implemented | Current user of a request scope |
| `savedObjects.client` | planned | Scoped and internal saved objects CRUD |
| `savedObjects.types` | planned | Saved object type declarations |
| `uiSettings` | planned | Advanced settings declarations and reads |
| `telemetry` | planned | Usage collectors, counters, EBT events |
| `features.privileges` | planned | Feature and privilege declarations |
| `tasks` | planned | Task type declarations and scheduling |
| `agentic.extensions` | planned | Agent Builder tools, skills, attachments; workflow steps |
| `capabilities` | planned | Capability providers and switchers |
| `spaces` | planned | Active space and space metadata |
| `security.authz` | planned | Privilege checks |
| `actions.connectorTypes` | planned | Connector type declarations and execution |
| `alerting.ruleTypes` | planned | Rule type declarations and executor services |
| `featureFlags` | planned | Feature flag reads |
| `encryptedSavedObjects` | planned | Encrypted type declarations and decrypting client |

Planned entries reserve the name and major. Their interfaces are not defined yet. Each entry also records how it crosses the boundary (`manifest`, `callback`, `host_call`, `local_lib`, `direct_es`), which is a useful guide when designing the next module.

## Manifest

```json
{
  "id": "grokdebugger",
  "version": "1.0.0",
  "protocol": 1,
  "needs": { "http.routes": 1, "elasticsearch": 1, "licensing": 1 },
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

- `needs` maps a module name to the exact major the plugin was built against.
- Each contribution kind is owned by a module (`routes` by `http.routes`), and that module must be in `needs`.
- Route `security` is required and uses core's shape. Disabling authz requires a reason.
- Route ids are unique and are how the host names a route in a callback.
- `schemas` on a route are documentation. The plugin validates its own input, so 400 responses match what core would produce.
- `extensions.contributes` is reserved for contributions to other plugins' extension points. It is specified and not implemented.

`validateManifest` applies the schema plus cross-field rules that JSON Schema cannot express. The host refuses an invalid manifest at registration.

## Wire protocol

Protocol version 1 is HTTP with JSON bodies in both directions. Module operations live at `/v1/{module}@{major}/{op}`.

Host API, served by Kibana on a separate listener bound to `127.0.0.1` on an ephemeral port:

| Operation | Method and path |
| --- | --- |
| `host_getDescriptor` | `GET /v1/host` |
| `logging_v1_write` | `POST /v1/logging@1/write` |
| `elasticsearch_v1_request` | `POST /v1/elasticsearch@1/request` |
| `licensing_v1_getLicense` | `POST /v1/licensing@1/getLicense` |
| `identity_v1_getCurrentUser` | `POST /v1/identity@1/getCurrentUser` |

Plugin API, served by the plugin process:

| Operation | Method and path |
| --- | --- |
| `plugin_getHealth` | `GET /v1/health` |
| `plugin_getManifest` | `GET /v1/manifest` |
| `plugin_init` | `POST /v1/init` |
| `http_routes_v1_invoke` | `POST /v1/http.routes@1/invoke` |

Lifecycle of a process the host spawns:

1. The host starts the process with `KBN_SDK_SECRET`, `KBN_SDK_HOST_URL`, `KBN_SDK_LISTEN_HOST` and `KBN_SDK_LISTEN_PORT` in its environment.
2. The process prints 1 readiness line on stdout, `{"type":"ready","pluginId":"...","protocol":1,"port":12345}`.
3. The host checks `/v1/health`, compares `/v1/manifest` with the manifest it registered, then calls `/v1/init` with the host descriptor, the resolved module majors and the plugin config.
4. Each matching Kibana request becomes 1 `http_routes_v1_invoke` call carrying a scope envelope.
5. Log records are JSON lines on stdout (`{"type":"log",...}`). A process the host did not spawn uses `logging_v1_write` instead.
6. With `KBN_SDK_PARENT_WATCH=stdin` the process exits when its stdin closes, so it never outlives Kibana.

A process the host did not spawn (`url` placement) skips steps 1 and 2. The operator gives Kibana its URL and shared secret, and the host starts at step 3.

Errors use 1 envelope everywhere, `{"error":{"code","message","statusCode?","details?"}}`. The codes are `bad_request`, `unauthorized`, `forbidden`, `not_found`, `not_available`, `scope_closed`, `aborted`, `timeout`, `incompatible`, `unavailable`, `upstream_error` and `internal_error`. `not_available` means the module exists but this host cannot serve the operation (for example, licensing without the licensing plugin).

Elasticsearch responses are data. Any HTTP response from Elasticsearch, including 4xx and 5xx, comes back as `200` with `{statusCode, headers, body}`. Only transport failures use the error envelope. The Node runtime wraps this in the official `@elastic/elasticsearch` client, so plugin code sees the usual `ResponseError`.

## Versioning

There are 3 independent version numbers.

- **Protocol** (`1`) covers transport, authentication, lifecycle and the envelope. It changes rarely.
- **Module majors** cover each module's operations and types. A breaking change to `elasticsearch` creates `elasticsearch@2`. A host may serve several majors of a module side by side.
- **Plugin version** is the plugin's own semver, checked for equality between the registered manifest and the running process.

`negotiate(manifest, hostDescriptor)` requires the same protocol and, for each needed module, a major the host serves. On a mismatch the host logs the reasons once, answers the plugin's routes with `503` and an `incompatible` envelope, and Kibana keeps running. This is what lets a plugin process ship on its own schedule. It declares the majors it was built against, and any Kibana that serves those majors can run it.

## Security model

- The host API listens on loopback only.
- Each registered plugin has a 256-bit shared secret. Every call in both directions carries a compact JWS (HS256) bearer token with `pluginId`, an optional `scopeId`, the principal, space and request id, and a short expiry.
- A request scope opens when Kibana receives a request and closes when the response is sent or the client goes away. Host calls for a closed scope fail with `scope_closed`, and in-flight work for it is aborted.
- Authority comes from the host's scope table. A plugin holding the secret can mint tokens, but a token only works for a scope the host opened for that plugin and that is still open.
- The host enforces `needs`. A call to a module the plugin did not declare, or at a different major, fails with `forbidden`.
- Credentials stay in Kibana. The host attaches the end user's credentials to Elasticsearch calls itself, and credential headers are removed from the request copy sent to the plugin.

## Relationship to remotable and Extensions

The remotable work defines how Kibana code can run behind a boundary, with tokens, `needs`, `bind`, leases, scopes and `in_process`, `worker_thread` and `child_process` backends. We reuse that vocabulary on purpose. `RemoteToken` identifies modules, `needs` is the manifest's dependency list, and a request scope is a lease that is acquired, used and released. The host's placements (`in_process`, `child_process`, `url`) follow remotable's backends.

This package explores 1 more backend, an `http` boundary, and adds what that boundary needs: a language-neutral spec, explicit versioning per module, negotiation and a handshake. Our intent is for this to feed into remotable and Extensions. Where they already settle a question, they take precedence.

## What is PoC-grade

- Only the 6 implemented modules have interfaces. The 14 planned modules are names.
- Request and response bodies are JSON only. Streaming, file uploads and binary bodies are not supported.
- `direct` Elasticsearch access (the plugin talks to Elasticsearch with a host-issued credential) is specified in the types and returns `not_available`.
- The shared secret is the only key. There is no rotation, and tokens are not bound to a connection.
- Translations are not delivered to plugin processes, so messages produced there are English.
- The manifest schema is checked with Ajv in a separate process in tests, because Kibana's jest environment forbids code generation.
- Remote plugin config is passed through without schema validation.
