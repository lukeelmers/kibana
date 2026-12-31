# Platform SDK API surface

This is the API surface catalog for the platform SDK. It names every capability module a plugin can use across the process boundary, the operations in each module, and the Kibana APIs each operation replaces. The types live next to this file, `catalog.json` is the machine-readable form, and `scripts/build_catalog.js` joins both with the SDK surface audit.

The catalog is a specification. It adds no host code. 6 modules are implemented on the PoC branch, 5 are being implemented in parallel, and the rest are specified here.

## Summary

- **43 modules** at version 1.0. 28 server, 15 browser. 162 operations.
- The catalog fully covers **93 of 240 server plugins** and **38 of 235 browser plugins**. 178 server and 141 browser plugins are within 5 missing APIs.
- Fully covered plugins hold 2.8% of server LOC and 0.8% of browser LOC. The plugins that fit are small. The large ones each depend on a long tail of APIs that no SDK should carry.
- Callback modules carry the design risk. We specify the connector and rule executor contracts precisely, and we pick Microsoft Teams as the first connector port.
- We recommend 1 SDK made of independently versioned capability modules. The catalog supports that position and shows 3 places where it strains.
- The SDK and remotable solve different problems. The SDK is the versioned, language-neutral contract for code that ships out of band. Remotable is same-build isolation inside Kibana. We map one onto the other and propose 6 convergence steps.

## How to read the catalog

Each module has the same parts.

| Part | Meaning |
|---|---|
| `contributions` | Registration as manifest data. Each plugin-owned kind maps to an extension point id (e.g. `actions.ConnectorType`) that the manifest lists in `extensions.contributes`, the field the Registry Extensions proposal reserves. |
| `hostCalls` | Plugin to Kibana. Async, JSON in and out, made inside a scope. |
| `callbacks` | Kibana to plugin. Async, JSON in and out, with a deadline and abort. |
| `permissions` | Declared in the manifest. Kibana refuses an operation that needs an undeclared permission. |
| `coveredWithoutOperation` | Kibana APIs the module covers with data delivered at init or a linked library. |
| `omitted` | APIs we leave out of 1.0, with the reason. |

Every operation's JSDoc names the Kibana APIs it replaces with plugin counts. The build script checks every count in the specs and every "(N plugins)" in the JSDoc against the audit. All 207 JSDoc counts and every spec count match.

`serializability.ts` is a type-level test. It asserts that every host call and callback interface in the catalog uses only JSON-serializable types, and it contains negative cases (a function in params, a `Date`, a `Map`, `unknown`, a synchronous member) that must fail to compile. The only exceptions are the browser `Live` interfaces in `browser/live.ts`, which pass DOM elements, history objects and React nodes in the same page.

## Modules

"Plugins today" counts distinct plugins using any API the module replaces. "APIs" counts distinct replaced Kibana APIs, where a family such as `type.ElasticsearchClient.*` counts once. "Ops" counts contributions, host calls and callbacks.

### Server

| Module | Version | Kind | Status | Plugins today | Ops | APIs | Notes |
|---|---|---|---|---|---|---|---|
| logging | 1.0 | local_lib, host_calls | implemented | 174 | 1 | 3 | Logger is local; records ship in batches. |
| config | 1.0 | local_lib | implemented | 164 | 0 | 12 | Config, env and host info delivered at init. |
| http.routes | 1.0 | manifest, callbacks | implemented | 133 | 2 | 14 | Routes as data. `registerRouteHandlerContext` becomes local code. |
| elasticsearch | 1.0 | host_calls | implemented | 139 | 1 | 9 | 1 `request` op; runtimes wrap their usual client. |
| licensing | 1.0 | host_calls, events, manifest | implemented | 58 | 3 | 11 | 1.1 adds feature usage. |
| identity | 1.0 | host_calls | implemented | 61 | 6 | 16 | Current user, profiles, audit, API keys. |
| savedObjects.types | 1.0 | manifest, host_calls | being implemented | 81 | 2 | 6 | Types as data; migrations as JSON model versions. |
| savedObjects.client | 1.0 | host_calls | being implemented | 109 | 11 | 24 | Scoped client subset. |
| tasks | 1.0 | manifest, callbacks, host_calls | being implemented | 36 | 9 | 8 | Task types as data, `run` callback. |
| telemetry | 1.0 | manifest, callbacks, host_calls | being implemented | 70 | 6 | 6 | Usage collectors with a `fetch` callback. |
| featureFlags | 1.0 | manifest, host_calls, events | being implemented | 23 | 2 | 3 | Declared flags, async evaluation. |
| uiSettings | 1.0 | manifest, host_calls | specified | 77 | 5 | 11 | Settings as data. |
| features.privileges | 1.0 | manifest, host_calls | specified | 67 | 3 | 4 | Kibana features as data. |
| capabilities | 1.0 | manifest, callbacks, host_calls | specified | 28 | 4 | 3 | Defaults as data; switcher callback. |
| spaces | 1.0 | host_calls | specified | 27 | 3 | 6 | Active space and space list. |
| security.authz | 1.0 | host_calls, local_lib | specified | 26 | 2 | 10 | `checkPrivileges` and a local actions builder. |
| encryptedSavedObjects | 1.0 | manifest, host_calls | specified | 18 | 4 | 8 | Encrypted attributes declared; decrypt needs a permission. |
| actions.connectorTypes | 1.0 | manifest, callbacks, host_calls | specified | 22 | 10 | 10 | Full executor contract. |
| alerting.ruleTypes | 1.0 | manifest, callbacks, host_calls, local_lib | specified | 16 | 4 | 12 | Full executor contract. |
| alerting.rules | 1.0 | host_calls | specified | 20 | 6 | 13 | Rules client subset. |
| agentic.extensions | 1.0 | manifest, callbacks, host_calls | specified | 34 | 11 | 7 | Tools, skills, attachments, workflow steps and triggers. |
| http.outbound | 1.0 | host_calls | specified | 6 | 2 | 1 | Outbound HTTP through Kibana's proxy and allowlist. |
| inference | 1.0 | manifest, host_calls | specified | 18 | 6 | 7 | Non-streaming chat completion; inference features. |
| eventLog | 1.0 | manifest, host_calls, local_lib | specified | 8 | 3 | 6 | Providers as data, batched writes. |
| share.locators | 1.0 | manifest, callbacks, host_calls | redesign | 15 | 3 | 2 | Path templates; custom locators as a callback. |
| dataViews | 1.0 | host_calls, local_lib | redesign | 22 | 7 | 2 | `DataViewSpec` on the wire, local read-only view. |
| embeddable.definitions | 1.0 | manifest, callbacks | redesign | 16 | 3 | 2 | JSON Schema and reference pointers; batched transforms. |
| expressions.functions | 1.0 | manifest, callbacks | redesign | 14 | 2 | 1 | Specified, and we recommend against porting. |

### Browser

| Module | Version | Kind | Status | Plugins today | Ops | APIs | Notes |
|---|---|---|---|---|---|---|---|
| browser.config | 1.0 | local_lib | specified | 162 | 0 | 4 | Delivered in the mount context. |
| browser.http | 1.0 | host_calls, local_lib | being implemented | 130 | 2 | 13 | `fetch` to the plugin's own routes. |
| browser.notifications | 1.0 | host_calls | being implemented | 107 | 6 | 9 | Toasts as data. |
| browser.chrome | 1.0 | host_calls | being implemented | 74 | 5 | 7 | Breadcrumbs, title, badges. |
| browser.application | 1.0 | manifest, host_calls, callbacks, local_lib | being implemented | 138 | 5 | 12 | Apps as data; `mount` gets a live element and the mount context. |
| browser.uiSettings | 1.0 | manifest, host_calls, local_lib | being implemented | 91 | 4 | 11 | Declared reads arrive in the mount context. |
| browser.rendering | 1.0 | host_calls, local_lib | being implemented | 63 | 2 | 5 | Inverted `addContext`, plus theme and i18n. |
| browser.analytics | 1.0 | manifest, host_calls | specified | 72 | 3 | 5 | Event types as data. |
| browser.licensing | 1.0 | host_calls | specified | 48 | 2 | 4 | Snapshot plus subscription. |
| browser.featureFlags | 1.0 | host_calls, local_lib | specified | 30 | 1 | 2 | Declared flags in the mount context. |
| browser.spaces | 1.0 | host_calls | specified | 30 | 1 | 2 | Active space. |
| browser.identity | 1.0 | host_calls | specified | 21 | 2 | 2 | Current user and profile. |
| browser.overlays | 1.0 | host_calls | redesign | 44 | 3 | 3 | Confirm as data; flyouts and modals stay live. |
| browser.share.locators | 1.0 | manifest, host_calls, local_lib | redesign | 65 | 3 | 2 | `navigate` and `getUrl` as host calls. |
| browser.registries | 1.0 | manifest | specified | 60 | 2 | 3 | Management apps and feature catalogue as data. |

"Being implemented" on the browser side means the module exists in the browser SDK package on the remote UI branch, under a shorter name (`http@1`, `notifications@1`, `chrome@1`, `navigation@1`, `uiSettings@1`, `rendering@1`, `theme@1`, `i18n@1`).

## Coverage

We recompute coverage against the catalog with the audit's method, so the numbers compare with the audit's v0. A plugin side uses an API when the audit records a contract usage. Whole-service handles are excluded. Every Elasticsearch endpoint counts as 1 unit. APIs of kind `local_utility` count as covered because they ship as linked libraries. A plugin is fully covered when every API it uses is in the catalog.

| Side | Plugins | Fully covered | LOC share | Within 2 | LOC share | Within 5 | LOC share |
|---|---|---|---|---|---|---|---|
| Server | 240 | 93 | 2.8% | 146 | 9.5% | 178 | 14.3% |
| Browser | 235 | 38 | 0.8% | 92 | 5.1% | 141 | 10.6% |
| Server, no redesign modules | 240 | 65 | 1.9% | 142 | 8.2% | 175 | 13.5% |
| Browser, no redesign modules | 235 | 34 | 0.6% | 80 | 3.0% | 131 | 8.9% |
| Audit v0, server | 240 | 79 | 3.3% | 144 | 8.8% | 179 | 16.6% |
| Audit v0, browser | 235 | 43 | 0.7% | 90 | 2.6% | 147 | 10.4% |

The audit's v0 includes every API of 25 modules, 757 server and 454 browser APIs. The catalog names 162 operations, which cover 596 audit API paths on the server (310 of them Elasticsearch endpoints) and 130 in the browser. The catalog reaches the same fit as v0 with a much smaller surface, and it adds the redesigns v0 left out. It loses a few small plugins v0 covered through rarely used APIs we chose to omit (e.g. `asSecondaryAuthUser`, `chrome.project.*`, `savedObjects.createImporter`).

### Curve

Coverage grows as modules land, in status order.

| Through | Modules | Server fully | Server within 2 | Server within 5 | Browser fully | Browser within 2 | Browser within 5 |
|---|---|---|---|---|---|---|---|
| Implemented | 6 | 33 | 90 | 125 | 19 | 44 | 77 |
| Being implemented | 17 | 40 | 111 | 154 | 32 | 64 | 108 |
| Specified | 37 | 68 | 143 | 175 | 35 | 85 | 134 |
| Redesign | 43 | 93 | 146 | 178 | 38 | 92 | 141 |

16 server and 19 browser plugins use only linked libraries or no counted API, so the curve starts there. A greedy order on the server puts `expressions.functions` and `embeddable.definitions` first because they close many tiny plugins at once, then uiSettings, http.routes, elasticsearch, licensing and the saved object modules. The first 12 greedy server modules reach 77 fully covered plugins. In the browser, http, application and notifications reach 31.

### Top remaining blockers

Ranked by plugins blocked after the full catalog. "Only" is the number of plugins for which it is the last missing API.

| Side | API | Plugins | Only | Why it is not in the catalog |
|---|---|---|---|---|
| Server | `plugin.workflowsManagement.setup.management` | 14 | 0 | Workflows clients belong to the Workflows and remotable work. We do not specify a competing client. |
| Server | `type.IScopedClusterClient.asSecondaryAuthUser` | 13 | 4 | 1.1 candidate on `elasticsearch.request`. Needs the end user credential forwarded by the host. |
| Server | `plugin.workflowsExtensions.start.getClient` | 12 | 0 | Same as Workflows management. |
| Server | `plugin.workflowsExtensions.start.initManagedWorkflowsClient` | 10 | 0 | Same. |
| Server | `plugin.ruleRegistry.start.getRacClientWithRequest` | 9 | 1 | Alerts-as-data client. Follows `alerting.ruleTypes`. |
| Server | `core.setup.pricing.registerProductFeatures` | 8 | 0 | Data; a 1.1 contribution kind. |
| Server | `plugin.fleet.start.packagePolicyService` | 8 | 0 | Fleet domain service; needs its own module. |
| Browser | `plugin.data.start.query.timefilter` | 33 | 0 | Data plugin browser services. |
| Browser | `plugin.data.start.search` | 26 | 1 | Same. |
| Browser | `plugin.dataViews.start.create` | 25 | 0 | Browser data views; the server redesign applies. |
| Browser | `plugin.cps.start.cpsManager` | 20 | 2 | Cross-project search manager. |
| Browser | `plugin.expressions.setup.registerFunction` | 18 | 0 | Expressions family. |
| Browser | `plugin.embeddable.setup.registerEmbeddablePublicDefinition` | 17 | 0 | Browser embeddables render live React. |
| Browser | `plugin.uiActions.start.addTriggerActionAsync` | 17 | 0 | UI actions run plugin code in the page. |

The browser list is the data plugin. Timefilter, search, query state, filters and data views block more browser plugins than everything else combined. A browser `data@1` module (search through the host, query state as a subscribed snapshot, data views as specs) is the next module to specify if browser coverage matters.

### Coverage is an upper bound

The audit's blind spots all make usage counts low, which makes coverage high.

- `KibanaRequest` members (auth, space from the request) are not counted.
- `@kbn/server-route-repository` resources and dynamic plugin access are partly missed.
- Untyped callback parameters and custom React hooks other than `useKibana` are missed.
- Domain client results are followed only by name.
- Bare references to a contract with no member access are not counted.
- `@kbn/*` helper packages appear only as imports, and imports do not count.

The catalog adds 2 more. Family entries (`initContext.config.*`, `plugin.cloud.*`, `type.IScopedClusterClient.asCurrentUser*`) assume every member of the family maps to the module. We checked that by reading the members. We have not ported code that uses them. The audit also marks some simple APIs `needs_redesign`. `registerReadOnlyVisType` takes 1 string and is data as it stands, and endpoint calls such as `asCurrentUser.esql` are plain Elasticsearch requests the audit marks `needs_redesign`. We count both as covered.

## Redesigns

The audit marks 6 heavily used APIs `needs_redesign`. Each redesign below keeps the plugin's intent and moves functions out of registration.

### registerRouteHandlerContext (30 server plugins)

Today a plugin adds a property to every route's context, built per request from other services.

```ts
// saved_objects_tagging
http.registerRouteHandlerContext('tags', async (context, req) =>
  new TagsRequestHandlerContext(req, await context.core, security));
```

After, the plugin builds the same object inside its own process from the scope token, as a local library. No operation crosses the boundary.

```ts
const tags = (scope: Scope) => new TagsRequestHandlerContext(scope, sdk);
```

Cost to authors is low. The hard case is cross-plugin use, where plugin B reads `context.tags` that plugin A registered. Those consumers call plugin A through its routes or a module instead. We have not measured how many call sites do this.

### dataViewsServiceFactory (19 server plugins)

Data views cross as `DataViewSpec`, the plain object `toSpec()` already produces. Kibana keeps the service, field caps caching and runtime fields. The runtime ships a read-only local view for synchronous field lookups.

```ts
// before (transform)
const dataViewsService = await dataViews.dataViewsServiceFactory(
  savedObjects.getScopedClient(req), elasticsearch.client.asScoped(req).asCurrentUser, req);
await dataViewsService.createAndSave({ title: destIndex, timeFieldName, runtimeFieldMap }, false, true);

// after
await sdk.dataViews.create({ spec: { title: destIndex, timeFieldName, runtimeFieldMap }, persist: true });
```

Read-only call sites port mechanically. Call sites that mutate a `DataView` instance and save it rewrite to `update` with a spec patch. A grep of the 34 files that call the factory shows only the 7 operations we specify.

### Embeddable server definitions (16 server plugins)

2 tiers. Most types become data, a JSON Schema plus JSON Pointers to the fields that hold saved object ids. Dashboard extracts and injects references itself. Types that reshape state implement 1 batched callback, `transformPanels`, called once per type per dashboard.

```ts
// before (dashboard_markdown)
embeddable.registerEmbeddableServerDefinition(MARKDOWN_EMBEDDABLE_TYPE, {
  title: 'Markdown', getSchema: () => markdownEmbeddableSchema, getTransforms });
```

```json
"embeddableTypes": [{ "type": "DASHBOARD_MARKDOWN", "title": "Markdown",
  "schema": { "...": "JSON Schema generated from the zod schema" },
  "references": [{ "pointer": "/savedObjectId", "type": "markdown", "name": "savedObjectRef" }] }]
```

Authors generate JSON Schema from zod at build time. Dashboard pays the larger cost. Its transform path is synchronous today and must become async and batched for tier 2 types, with a latency cost on every dashboard read that contains them. This is the hardest sync to async change on the server.

### expressions.registerFunction (14 server plugins)

All 14 are the expressions family (canvas, charts, data, lens, the `expression*` renderers). The interpreter calls `fn` once per pipeline step. A callback per step would turn every step into a round trip for small pure functions. We specify the contract so an out-of-tree visualization could contribute a function, and we recommend these plugins stay in process as part of Kibana's rendering core.

### Share locators (13 server, 51 browser consumers)

Declaring a locator becomes data. Most `getLocation` functions build a path from params, so a path template with an encoding per parameter covers them, and Kibana evaluates it with no round trip. Locators that need code declare `custom: true` and implement a `getLocation` callback. Consumers get 2 async host calls.

```ts
// before (ingest pipelines, browser)
const locator = services.share.url.locators.get(INGEST_PIPELINES_APP_LOCATOR);
locator?.navigate({ page: INGEST_PIPELINES_PAGES.EDIT, pipelineId: name });

// after
sdk.locators.navigate({ locatorId: INGEST_PIPELINES_APP_LOCATOR,
  params: { page: INGEST_PIPELINES_PAGES.EDIT, pipelineId: name } });
```

The sync to async hard case is `getUrl` during render for `href` attributes. `getRedirectUrl` is a pure function of id and params (`/app/r?l=<id>&p=<rison>`), so it stays a local synchronous helper and serves as the `href` while `getUrl` resolves. `useUrl` keeps its hook shape on top of `getUrl`.

### rendering.addContext (48 browser plugins)

We invert the call. The plugin asks Kibana to render a node into an element, and Kibana wraps it in its providers and owns the React root.

```tsx
// before (watcher)
render(rendering.addContext(<KibanaContextProvider services={...}><App /></KibanaContextProvider>), element);
return () => unmountComponentAtNode(element);

// after
return sdk.rendering.render({ node: <KibanaContextProvider services={...}><App /></KibanaContextProvider>, element });
```

Cost is 1 to 3 lines per call site. The provider set can then change in Kibana without a plugin release. This still passes a live React node in the same page. Iframe or worker isolation would need a different contract.

### Sync to async hard cases

| Case | Today | Catalog answer |
|---|---|---|
| Browser `uiSettings.get` during render | Synchronous read, 91 plugins | Declared reads arrive in the mount context as a snapshot, with a subscription for changes. Undeclared keys are an async host call. |
| Browser license, feature flags, space, user | Observables and sync getters | Same mount context snapshot plus subscriptions. |
| Rule executor `alertsClient.report` | Synchronous, many calls per run | A local alerts client in the runtime answers from the tracked alerts snapshot and stages reports. 1 batched host call commits them. |
| Embeddable `transformIn` and `transformOut` | Synchronous in dashboard handlers | Data tier needs no call. Tier 2 is 1 batched callback per type per dashboard. |
| Locator `getUrl` in render | Async today, used as sync via `getRedirectUrl` | Local `getRedirectUrl` helper. |
| Data view field lookups | Methods on a class | Local read-only view over a spec. |

## Callback modules

### Connector types

`actions.connectorTypes@1` keeps the actions plugin and Task Manager in Kibana. They own connector CRUD, secrets, authorization, queuing, retries, the event log and telemetry. The plugin owns what happens when a connector runs. The contract, in order:

1. Kibana checks license, enabled types and authorization, as today.
2. Kibana decrypts secrets, validates `config`, `secrets` and `params` against the JSON Schemas in the declaration, and checks every declared URL field against `xpack.actions.allowedHosts`. Validation failures never reach the plugin.
3. Kibana calls `execute` in a scope. A request scope when there is a user (an `_execute` call, or a rule action with the rule's API key). A background scope otherwise. The deadline is the smallest of the type's timeout, the task timeout and the route timeout.
4. The plugin calls out through `http.outbound@1`. Kibana applies proxy, TLS and allowlist policy and counts request bytes for usage telemetry.
5. The plugin returns `{ status, data?, message?, retry? }`. `retry` is `boolean | EpochMillis` (a `Date` today). Kibana writes the event log and maps `retry` onto Task Manager.

Thrown errors map to `retry: false`. Timeouts and an unreachable plugin map to `retry: true`, so a restarting plugin does not lose queued notifications. Delivery is at least once, and `executionId` is stable across retries for idempotency keys. Decrypted secrets cross the boundary in the callback body, only to the plugin that declared the type.

**Microsoft Teams** (`.teams`) is the first port.

| Candidate | Fit |
|---|---|
| Teams | 268 LOC. 1 secret (`webhookUrl`), 1 param (`message`), no config, no sub-actions, no OAuth. Uses the shared axios `request` helper with configuration utilities and the usage collector, which map 1 to 1 onto `http.outbound`. Exercises retry with `Retry-After`. Its custom secrets validator (`ensureUriAllowed`) becomes a declared URL field. Gold license and 5 feature ids exercise the declaration. |
| Slack (webhook) | Calls `@slack/webhook` with its own proxy agents, bypassing the shared helper, and renders templates with `renderParameterTemplates`. More to change. |
| Webhook | Config with headers, auth modes, certificates and SSL overrides. Too much surface for a first port. |
| PagerDuty | Sub-fields with dates and dedup keys. A good second port. |

11 stack connector types use `ensureUriAllowed`, so declarative URL fields cover a common pattern.

### Rule types

`alerting.ruleTypes@1` follows the same shape. Rule types are data (params JSON Schema, action groups, alert definition, references in params by JSON Pointer). `executeRule` is 1 callback per run with params, state, previous run info and a tracked alerts snapshot. The runtime gives the executor a local synchronous alerts client that answers from the snapshot and generates ids for new alerts. Reports are staged with batched `reportAlerts` host calls and commit when the executor returns successfully. A timeout with `cancelAlertsOnRuleTimeout` discards staged alerts, which matches today's semantics.

## 1 SDK or several

We recommend 1 SDK made of independently versioned capability modules. Platform services (Kibana itself, and later shared services that run as their own tier) expose the same module contract with tenant and identity explicit in the scope. Local utilities stay linked libraries.

The catalog supports that position on ownership, the wire and languages.

- 16 of 28 server modules are owned by Core or Security. The other 12 are owned by ResponseOps, Shared UX, Discover, Dashboards, Search ML and Agent Builder teams. Each team can ship a module minor on its own schedule because negotiation is per module.
- Every module uses the same scope token, error envelope, placement and path scheme (`/v1/<module>@<major>/<op>`). No module needed anything else.
- The serializability test passes for every non-live interface. Nothing in a server module requires TypeScript.

It strains in 3 places.

1. Browser and server versions diverge. The browser SDK package uses integer majors (`http@1`) and the server uses `major.minor`. The same capability (licensing, spaces, identity, feature flags) appears on both sides with different shapes. We keep separate `browser.*` modules and align the version format on `major.minor` for both.
2. Linked libraries version with the runtime. Config, the logger, the `security.authz` actions builder, the data view read-only view and the locator redirect helper ship in the runtime. A fix there needs a runtime release, which couples those modules to the runtime version. We accept that and keep linked code small.
3. Plugin-owned registries are half platform, half domain. `agentic.extensions` overlaps with Workflows and remotable, and `http.outbound` is generic but exists because connectors need it. These are the modules most likely to move between owners, and per-module versioning is what makes that cheap.

## Versioning and compatibility

These rules let a plugin ship out of band from Kibana.

| Rule | Detail |
|---|---|
| Module version | `name@major.minor`, independent per module. |
| Breaking change | A new major of that module only. Removing or renaming an op, adding a required param, or narrowing a result type is breaking. |
| Minor | Adds ops, optional params, result fields, contribution kinds or events. Each op carries `since`. |
| Negotiation | At registration. Same major, host minor at least the plugin's minor. A plugin may declare an optional minimum and feature-detect newer ops. |
| Unknown fields | Plugins and hosts ignore unknown fields. Hosts never send a field a plugin must understand to a plugin that declared an older minor. |
| Deprecation | A host supports a module's previous major alongside the current one for the whole window. |
| Window | 6 months on serverless. On stateful, the previous major stays for at least 2 stack minors after its successor ships. |
| Skew | A plugin built against stack N runs on N-1 and N+1 when its module majors are supported there. That is the target for stateful. |
| Callbacks | Kibana calls a callback with the shape of the minor the plugin declared. New callback fields are optional. |
| Errors | The error code list is closed per protocol version. New codes need a protocol minor, and plugins treat unknown codes as `internal`. |

Serverless ships Kibana weekly and plugins at their own pace, so a time window fits. Stateful customers upgrade in steps, so a version window fits. A module major therefore lives for the longer of the 2.

## Relation to remotable and extensions

Remotable moves CPU-heavy code off Kibana's event loop inside the same build. Registry Extensions replace plugin dependencies for registries with manifest-declared extension points. The SDK is the versioned, language-neutral contract for code that ships and runs outside Kibana's build. All 3 share most of their vocabulary.

| SDK | Remotable (MVP design; prototype in elastic/kibana#309819) | Extensions (proposal; draft in elastic/kibana#306764) |
|---|---|---|
| Module `owner.name@major.minor` | `RemoteToken { owner, name, id }`, no version | Extension point id `owner.Point` |
| Host call | Capability bound with `core.remote.bind(token, factory)` | Owner's own API |
| Callback | Method on the remote module, through a lease | none |
| Scope token (request or background) | `lease.asScoped({ request })` / `lease.remote`, `RemoteScope.getRequest()` | none |
| Deadline and abort | `RemoteScope.getAbortSignal()` | none |
| Manifest permissions | `root.needs` (least privilege) | none |
| Manifest contributions | Future `contributions` with lazy modules | `extensions.contributes`, `toConstantValue` |
| Placement `in_process`, `child_process`, `url` | Backend `in_process`, `worker_thread`, `child_process` | In process only |
| Version negotiation | Same-build `graphSignature` | none |
| Error envelope with closed codes | none yet (stacks lost in the PoC) | Per-contribution isolation |
| JSON only | JSON strings plus Cap'n Web capability stubs | Any value |

**What Cap'n Web changes.** Cap'n Web adds promise pipelining and capability stubs. A stub can stand for a live object, such as a scoped client returned from a call. That is convenient for same-build TypeScript and wrong for the SDK, because a stub has no versioned shape and no meaning outside JavaScript. We would let Cap'n Web carry SDK calls between TypeScript placements and keep stubs out of SDK signatures. The serializability test already enforces that. Where a module needs a handle, it returns an id the next call passes back.

Convergence steps we suggest.

1. Name modules the way remotable names tokens. Module id `owner.name`, so a module and a token can be the same thing.
2. Add a version to tokens. `graphSignature` becomes the exact-match special case of module negotiation.
3. Merge `root.needs` and SDK permissions into 1 manifest declaration.
4. Use 1 scope model. The SDK scope token and remotable's prototype `scopeId` are the same idea. Kibana resolves both to a stored request and never serializes it.
5. Make SDK contributions the `toConstantValue` case of Extensions. Kibana acts as the contributor on a remote plugin's behalf, which needs Extensions to accept contributions from the manifest.
6. Leave workflow step execution, Agent Builder turns and Task Manager orchestration with remotable. `agentic.extensions` declares them as data and covers the out-of-process case only.

## What it would take

| Module | Effort | Owning area | Main risk |
|---|---|---|---|
| logging, config, http.routes, elasticsearch, licensing, identity | Done in the PoC | Core, Security | Production hardening (auth between processes, back pressure). |
| savedObjects.types, savedObjects.client | L | Core | Migrations as data. Model versions with code transforms need a callback. |
| tasks | M | ResponseOps | Task cost and claiming with remote runners. |
| telemetry | S | Core | Collector `fetch` latency on the snapshot path. |
| featureFlags | S | Core | Sync evaluation in hot paths. |
| uiSettings, features.privileges, capabilities, spaces | S each | Core, Security | Capability switchers that compute per request. |
| security.authz | M | Security | Privilege action strings built locally must match Kibana's. |
| encryptedSavedObjects | M | Security | Decrypted data crossing the boundary. |
| actions.connectorTypes | L | ResponseOps | Secrets in callback bodies, outbound HTTP policy. |
| alerting.ruleTypes | XL | ResponseOps | Alerts-as-data semantics under staged commits; rule run latency. |
| alerting.rules | M | ResponseOps | Rules client surface is wide. |
| agentic.extensions | L | Agent Builder | Overlap with remotable and Workflows. |
| http.outbound | M | ResponseOps with Core | Proxy, TLS and allowlist parity with the actions utilities. |
| inference | M | Search ML | Streaming needs a streaming transport. |
| eventLog | S | ResponseOps | Write volume. |
| share.locators | M | Shared UX | Custom locators cost a round trip in the browser. |
| dataViews | L | Discover | Mutation call sites and field refresh. |
| embeddable.definitions | L | Dashboards | Dashboard transform path becomes async. |
| expressions.functions | Not recommended | Dashboards | Round trip per pipeline step. |
| browser modules | M each, L for application and uiSettings | Core, Shared UX | Mount context snapshot freshness; live React exceptions. |

Plugins that can never fit, and why.

- **The expressions and visualization family** (14 server plugins, more in the browser). Every pipeline step would become a round trip, and these plugins are Kibana's rendering core.
- Kibana's platform services themselves (security, spaces, data, dataViews, embeddable, uiActions, cps, serverless, cloud). They implement the modules. They become hosts or platform-tier services, never SDK clients.
- The largest solution servers (securitySolution with 169 missing APIs, alerting with 98, nightshift investigations with 74, significant events with 54). Each depends on dozens of domain services. They split into smaller plugins first or stay in process.
- Browser plugins that render into other plugins' React trees (embeddables, UI actions, unified search bars). They need shared React identity and synchronous composition that a process boundary removes.

We recommend specifying a browser `data@1` module, adding `asSecondaryAuthUser` to `elasticsearch@1.1`, and porting the Teams connector next. Those 3 steps test the riskiest parts of the catalog against real code.
