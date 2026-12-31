# Platform SDK API surface

This is the API surface catalog for the platform SDK. It names every capability module a plugin can use across the process boundary, the operations in each module, and the Kibana APIs each operation replaces. The types live next to this file, `catalog.json` is the machine-readable form, and `scripts/build_catalog.js` joins both with the SDK surface audit. `verified_fit.json` records our source reading of every plugin side the coverage method says can move.

The catalog is a specification. It adds no host code. Where a module is implemented on the PoC branches, the catalog restates the implemented shapes, and every operation carries its own status.

## Summary

- **47 modules**, 29 server and 18 browser, with 181 operations. 52 operations are implemented on the PoC branches. The rest are specified here.
- **Plugins that can move today.** We read the source of every plugin side that the coverage method counts as fully covered and that provides no in-process contract (53 server, 13 browser). 30 server sides fit the catalog as it stands. They hold 0.6% of server code, and only 15 of them have runtime code (9 are empty sides, 6 only declare data). 44 server sides fit with a small change (1.1% of server code). In the browser, 3 sides fit and none of them has runtime code. 1 more fits with a small change.
- **Plugins that need redesigned APIs.** Without the 4 redesign modules the method counts 65 fully covered server plugins. With them it counts 93. Among the 44 server sides that fit or nearly fit, 3 depend on a redesign.
- **Plugins that can never fit.** 17 server plugins are in the expressions and visualization family, which we recommend keeping in process. 94 server and 110 browser plugins provide an in-process contract to other plugins. Each of those is itself a platform service, so extracting it means first turning its own contract into an SDK module for its consumers. The largest solution servers depend on dozens of domain services and split first or stay in process.
- Callback modules carry the design risk. We specify the connector and rule executor contracts against the current Kibana source, list the 3 small framework changes they need, and pick Microsoft Teams as the first connector port.
- We recommend 1 SDK made of independently versioned capability modules.

## How to read the catalog

Each module has the same parts.

| Part | Meaning |
|---|---|
| `contributions` | Registration as manifest data. Each plugin-owned kind maps to an extension point id (e.g. `actions.ConnectorType`) that the manifest lists in `extensions.contributes`, the field the Registry Extensions proposal reserves. |
| `hostCalls` | Plugin to Kibana. Server host calls take 1 JSON argument and return a promise of JSON. Browser members may be synchronous and take positional JSON arguments. |
| `callbacks` | Kibana to plugin. Async, JSON in and out, with a deadline and abort. |
| `permissions` | Declared in the manifest. Kibana refuses an operation that needs an undeclared permission. |
| `coveredWithoutOperation` | Kibana APIs the module covers with data delivered at init or a linked library. |
| `omitted` | APIs we leave out of 1.0, with the reason. |

Every operation and covered entry has a status. `implemented` means the shape exists on a PoC branch. `specified` means it is a proposal in this catalog. A module's status is the status of its 1.0 core. Proposed 1.1 additions to implemented modules are marked `specified` one by one.

Every operation's JSDoc names the Kibana APIs it replaces with plugin counts. The build script checks every count in the specs and every "(N plugins)" in the JSDoc against the audit. All 210 JSDoc counts and every spec count match.

`serializability.ts` is a type-level test with 3 rules.

- Server host calls and callbacks take exactly 1 JSON argument and return a promise of JSON or void. JSON excludes functions, class instances, symbols, symbol keys, bigints, `unknown`, `any`, `{}` and `object`. Overloads and optional later parameters fail.
- Browser members follow the same-page rule. They may be synchronous and positional, and data members must be JSON.
- Manifest contribution types must be JSON.

The file has 18 negative cases that must fail to compile, including the probes from the independent review. Live objects (DOM elements, history, React nodes and subscription callbacks) sit in `*Live` interfaces in 5 browser module files, with the brands in `browser/live.ts`. They exist because the browser contract is same-page JavaScript. An iframe or worker boundary would turn subscriptions into events and rendering into a declared UI schema, which this catalog does not specify.

Manifest strings (feature names, setting names and descriptions, app titles, connector and rule type names) are translated at registration today with `i18n.translate`. In a manifest they become message ids with an English default, and the plugin ships a translations file the host loads. The catalog types keep them as `string` for brevity.

## Modules

"Plugins today" counts distinct plugins using any API the module replaces. "APIs" counts distinct replaced Kibana APIs, where a family such as `type.ElasticsearchClient.*` counts once. "Ops" counts contributions, host calls and callbacks. "Implemented" counts the ops that exist on a PoC branch. The table is generated from `catalog.json`.

### Server

| Module | Version | Status | Plugins today | Ops | Implemented | APIs |
|---|---|---|---|---|---|---|
| logging | 1.0 | implemented | 174 | 1 | 1 | 3 |
| config | 1.0 | implemented | 164 | 0 | 0 | 12 |
| http.routes | 1.0 | implemented | 133 | 2 | 2 | 14 |
| elasticsearch | 1.1 | implemented | 139 | 1 | 1 | 9 |
| licensing | 1.0 | implemented | 58 | 3 | 1 | 11 |
| identity | 1.0 | implemented | 61 | 6 | 1 | 16 |
| savedObjects.types | 1.0 | implemented | 81 | 2 | 1 | 6 |
| savedObjects.client | 1.0 | implemented | 109 | 12 | 11 | 25 |
| tasks | 1.0 | implemented | 36 | 9 | 5 | 8 |
| telemetry | 1.0 | implemented | 70 | 6 | 2 | 6 |
| featureFlags | 1.0 | implemented | 23 | 2 | 2 | 3 |
| contract | 1.0 | implemented | 0 | 4 | 4 | 0 |
| uiSettings | 1.0 | specified | 77 | 5 | 0 | 11 |
| features.privileges | 1.0 | specified | 67 | 3 | 0 | 4 |
| capabilities | 1.0 | specified | 28 | 4 | 0 | 3 |
| spaces | 1.0 | specified | 27 | 3 | 0 | 6 |
| security.authz | 1.0 | specified | 26 | 2 | 0 | 10 |
| encryptedSavedObjects | 1.0 | specified | 18 | 5 | 0 | 8 |
| actions.connectorTypes | 1.0 | specified | 22 | 10 | 0 | 10 |
| alerting.ruleTypes | 1.0 | specified | 14 | 4 | 0 | 9 |
| alerting.rules | 1.0 | specified | 20 | 6 | 0 | 13 |
| agentic.extensions | 1.0 | specified | 34 | 13 | 0 | 7 |
| http.outbound | 1.0 | specified | 6 | 2 | 0 | 1 |
| inference | 1.0 | specified | 19 | 6 | 0 | 7 |
| eventLog | 1.0 | specified | 8 | 3 | 0 | 6 |
| share.locators | 1.0 | redesign | 15 | 3 | 0 | 2 |
| dataViews | 1.0 | redesign | 22 | 7 | 0 | 2 |
| embeddable.definitions | 1.0 | redesign | 26 | 5 | 0 | 2 |
| expressions.functions | 1.0 | redesign | 14 | 2 | 0 | 1 |

`contract` serves contracts that plugins provide to each other, which the audit does not count as API usage. It covers function-free contracts called through callbacks. It cannot serve contracts that hand out live clients, React components or callbacks.

### Browser

| Module | Version | Status | Plugins today | Ops | Implemented | APIs |
|---|---|---|---|---|---|---|
| browser.config | 1.0 | specified | 162 | 0 | 0 | 22 |
| browser.http | 1.0 | implemented | 130 | 4 | 4 | 13 |
| browser.notifications | 1.0 | implemented | 107 | 6 | 3 | 9 |
| browser.chrome | 1.0 | implemented | 74 | 6 | 2 | 7 |
| browser.application | 1.0 | implemented | 119 | 6 | 5 | 11 |
| browser.capabilities | 1.0 | implemented | 94 | 1 | 1 | 1 |
| browser.uiSettings | 1.0 | implemented | 91 | 5 | 2 | 11 |
| browser.rendering | 1.0 | implemented | 48 | 1 | 1 | 1 |
| browser.theme | 1.0 | implemented | 16 | 2 | 2 | 3 |
| browser.i18n | 1.0 | implemented | 8 | 1 | 1 | 1 |
| browser.analytics | 1.0 | specified | 72 | 3 | 0 | 5 |
| browser.licensing | 1.0 | specified | 48 | 2 | 0 | 4 |
| browser.featureFlags | 1.0 | specified | 30 | 2 | 0 | 2 |
| browser.spaces | 1.0 | specified | 30 | 1 | 0 | 2 |
| browser.identity | 1.0 | specified | 21 | 2 | 0 | 2 |
| browser.overlays | 1.0 | redesign | 44 | 3 | 0 | 3 |
| browser.share.locators | 1.0 | redesign | 65 | 3 | 0 | 2 |
| browser.registries | 1.0 | specified | 60 | 2 | 0 | 3 |

The implemented browser modules live in `@kbn/platform-sdk-browser` on the remote UI branch under shorter names (`http@1.0`, `notifications@1.0`, `chrome@1.0`, `navigation@1.0`, `capabilities@1.0`, `uiSettings@1.0`, `i18n@1.0`, `theme@1.0`, `rendering@1.0`). Both sides use `major.minor` versions.

## Coverage

### Method

We recompute coverage against the catalog with the audit's method, so the numbers compare with the audit's v0. A plugin side uses an API when the audit records a contract usage. Whole-service handles are excluded. Every Elasticsearch endpoint counts as 1 unit. APIs of kind `local_utility` count as covered because they ship as linked libraries. A plugin is fully covered when every API it uses is in the catalog. LOC shares are over the whole side (all server or all browser code).

### The ladder

We report coverage as a ladder, most generous first. Each rung removes plugins we know cannot move for a stated reason.

| Rung | Server fully | LOC | Within 2 | LOC | Within 5 | LOC | Browser fully | LOC | Within 2 | LOC | Within 5 | LOC |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1. Audit method | 93 | 2.8% | 147 | 9.8% | 178 | 14.3% | 38 | 0.8% | 91 | 5.1% | 141 | 10.6% |
| 2. Without never-fit modules | 76 | 2.7% | 147 | 9.8% | 177 | 14.2% | 38 | 0.8% | 91 | 5.1% | 141 | 10.6% |
| 3. Without contract providers | 53 | 1.5% | 104 | 4.5% | 118 | 5.8% | 13 | 0.4% | 47 | 3.1% | 79 | 6.2% |
| Baseline, empty catalog | 16 | 0.1% | 55 | 0.4% | 79 | 1.2% | 19 | 0.3% | 44 | 0.9% | 77 | 2.1% |

- Rung 2 drops `expressions.functions` and `registerReadOnlyVisType`, which we recommend against porting. That removes 17 server plugins.
- Rung 3 drops every plugin whose own contract another plugin calls in process (94 server, 110 browser). The build reports 95 and 111 provider ids, because `savedObjects` and `notifications` also name core services. Such a plugin is a platform service. Extracting it means its contract must first become an SDK module (or a `contract` module entry) for its consumers. Rung 3 counts 53 of the 146 server and 13 of the 125 browser plugins that provide no contract.
- The baseline row is the empty catalog. 55 server plugins are within 2 missing APIs before any module exists, so "within 2" and "within 5" read as near misses only above that line.

### Source-verified fit

The ladder still counts what the audit can see. We read the source of every rung 3 side, plus 3 browser providers, 69 sides in all. Each got 1 of 3 verdicts with the cause. An agent read 62 sides. We re-read 21 of those (a third) and changed no verdict. The independent review read 7. The full table, with evidence per side, is `verified_fit.json` and the fix notes.

| Side | Read | Fits | Of which with runtime code | Fits or small change | Does not fit |
|---|---|---|---|---|---|
| Server, rung 3 | 53 (census) | 30 (0.6% LOC) | 15 (0.6% LOC) | 44 (1.1% LOC) | 9 (0.4% LOC) |
| Browser, rung 3 | 13 (census) | 3 (0.0% LOC) | 0 | 4 (0.0% LOC) | 9 (0.4% LOC) |

Fit rate on the server is 30 of 53 (57%), and 44 of 53 (83%) with small changes. In the browser it is 3 of 13 (23%), and 4 of 13 (31%) with small changes. Because rung 3 is a census, these are counts and need no extrapolation. The honest range for "can move today" is 15 to 30 server plugins (0.6% of server code), and 44 with small changes (1.1%).

Causes, counted per side (a side can have several).

| Cause | Small change | Does not fit |
|---|---|---|
| A catalog operation offers less than the call site needs | 7 | 7 |
| A helper package reads core from React context or takes live services | 6 | 8 |
| Library-only side with no runtime to port | 0 | 8 |
| Renders into other plugins' React trees | 0 | 5 |
| Reads `KibanaRequest` members | 3 | 1 |
| Provides an in-process contract the audit missed | 0 | 2 |
| Routes behind `@kbn/core-di`, the route repository, or ES transport options | 0 | 3 |
| Other (config descriptors, conditional registration, preboot) | 6 | 2 |

Since the reading we added several of the small changes it found to the catalog. Features have `privilegesTooltip` and a `when` condition, saved objects have `mergeAttributes`, `upsert` and `defaultSearchOperator`, and saved object management has `inAppUrl`. The verdicts above predate those additions. Still open are request-time setting values (`getValue({ request })`), config-conditional routes, a `userStorage` module, drilldown composition for embeddables, and config deprecations as manifest data.

### Closing the audit's blind spots

The reading found these misses in the extractor. Fixing them would make rung 1 close to the verified numbers without a manual pass.

- Routes and services bound through `@kbn/core-di`.
- `@kbn/server-route-repository` resources, which hide cross-plugin calls.
- Elasticsearch transport options such as `headers` for secondary auth.
- `@kbn/*` helper packages that read core from React context or take live clients.
- Library-only sides, sides with no runtime, and `browser: false` sides, which should not count as plugins that move.
- Provided contracts, from reverse dependencies in `kibana.jsonc` plus the usage data.
- `KibanaRequest` members, untyped callback parameters, and custom hooks other than `useKibana`.
- Name collisions. The rule registry's user-scoped alerts client was attributed to the rule executor alerts client.

### Without redesigns, and v0

The audit's v0 includes every API of 25 modules (757 server and 454 browser APIs) and excludes every `needs_redesign` API. The like-for-like comparison is the catalog without redesigns.

| Side | Catalog without redesigns | Catalog with redesigns | Audit v0 |
|---|---|---|---|
| Server fully covered | 65 (1.9%) | 93 (2.8%) | 79 (3.3%) |
| Browser fully covered | 34 (0.6%) | 38 (0.8%) | 43 (0.7%) |

Without redesigns the catalog covers fewer plugins than v0, with a much smaller surface. It omits rarely used APIs (e.g. `asSecondaryAuthUser`, `chrome.project.*`, `savedObjects.createImporter`). It beats v0 only by including redesigns. The "without redesigns" row still counts some `needs_redesign` APIs absorbed through family entries such as `asCurrentUser*`.

### Curve

Coverage grows as modules land, in status order. Each row uses operation status, so a proposed 1.1 operation on an implemented module counts as specified.

| Through | Modules | Server fully | Server within 2 | Server within 5 | Browser fully | Browser within 2 | Browser within 5 |
|---|---|---|---|---|---|---|---|
| Implemented | 21 | 37 | 102 | 143 | 30 | 60 | 104 |
| Specified | 41 | 68 | 144 | 175 | 35 | 84 | 133 |
| Redesign | 47 | 93 | 147 | 178 | 38 | 91 | 141 |

These are rung 1 numbers. Rung 3 and the verified fit apply to every row.

### Top remaining blockers

Selected, in rank order, by plugins blocked after the full catalog. "Only" is the number of plugins for which it is the last missing API.

| Side | API | Plugins | Only | Why it is not in the catalog |
|---|---|---|---|---|
| Server | `plugin.workflowsManagement.setup.management` | 14 | 0 | Workflows clients belong to the Workflows and remotable work. We do not specify a competing client. |
| Server | `type.IScopedClusterClient.asSecondaryAuthUser` | 13 | 4 | Candidate for `elasticsearch@1.2`. Needs the end user credential forwarded by the host. |
| Server | `plugin.workflowsExtensions.start.getClient` | 12 | 0 | Same as Workflows management. |
| Server | `plugin.workflowsExtensions.start.initManagedWorkflowsClient` | 10 | 0 | Same. |
| Server | `plugin.ruleRegistry.start.getRacClientWithRequest` | 9 | 1 | Alerts-as-data client. Follows `alerting.ruleTypes`. |
| Server | `core.setup.pricing.registerProductFeatures` | 8 | 0 | Data. A 1.1 contribution kind. |
| Server | `plugin.fleet.start.packagePolicyService` | 8 | 0 | Fleet domain service. Needs its own module. |
| Browser | `plugin.data.start.query.timefilter` | 33 | 0 | Data plugin browser services. |
| Browser | `plugin.data.start.search` | 26 | 1 | Same. |
| Browser | `plugin.dataViews.start.create` | 25 | 0 | Browser data views. The server redesign applies. |
| Browser | `plugin.cps.start.cpsManager` | 20 | 2 | Cross-project search manager. |
| Browser | `plugin.expressions.setup.registerFunction` | 18 | 0 | Expressions family. |
| Browser | `plugin.embeddable.setup.registerEmbeddablePublicDefinition` | 17 | 0 | Browser embeddables render live React. |
| Browser | `plugin.uiActions.start.addTriggerActionAsync` | 17 | 0 | UI actions run plugin code in the page. |

The browser list is the data plugin. Timefilter, search, query state, filters and data views block more browser plugins than everything else combined. A browser `data@1` module is the next module to specify if browser coverage matters.

## Redesigns

The audit marks 6 heavily used APIs `needs_redesign`. Each redesign keeps the plugin's intent and moves functions out of registration. Where a redesign does not fit important call sites, we say so. Those plugins are contract providers, so none of them is in the rung 3 count.

### registerRouteHandlerContext (30 server plugins)

Today a plugin adds a property to every route's context, built per request from other services. After, the plugin builds the same object inside its own process from the scope, as a local library. No operation crosses the boundary.

The hard case is cross-plugin use. Readers of `context.<name>` registered by another plugin exist for actions (alerting, monitoring), alerting (ml, monitoring, workflows_management), lists (security_solution), licensing (6 plugins, served by the licensing module), and search and savedQuery (data). Those owners need a module or a `contract` entry before their readers can move.

### dataViewsServiceFactory (19 server plugins by the audit, 38 files in about 25 plugins by grep)

Data views cross as `DataViewSpec`, the plain object `toSpec()` already produces. Kibana keeps the service, field caps caching and runtime fields. The runtime ships a read-only local view for synchronous field lookups. Every operation takes `as`, and `internalUser` needs a permission that also skips the capability check, which covers about 7 call sites on internal clients and 5 that pass `byPassCapabilities`. Lazy and existence methods map to `get`, `find` and `getDefault`. `create` with `persist` makes the view the space default when there is none, as today, and `makeDefault: false` turns that off.

It does not fit pass-through consumers that hand a `DataViewsService` to other in-process code (alerting executor services, data search and aggs, SLO, the security request context, logs_shared, infra and metrics_data_access). They stay in process or rewrite to host calls.

### Embeddable server definitions (26 server plugins)

Ground truth has more than schema and transforms. `getPinnedSchema`, `getComparators`, `getReplacementPanel` and drilldown inputs to `getTransforms` and `getSchema` are all in use. Dashboard, canvas and lens content management call the transforms.

2 tiers. Tier 1 is data, a JSON Schema plus JSON Pointers to the fields that hold saved object ids. Today only 2 of 29 production types qualify (about 3 if the container converted legacy titles, time ranges and drilldowns generically). Tier 2 is the main path. A type implements 1 batched callback, `transformPanels`, called once per type per dashboard or workpad, with the container's references for by-value panels stored before 7.12. Comparators and replacement panels are batched callbacks too.

```json
"embeddableTypes": [{ "type": "DASHBOARD_MARKDOWN", "title": "Markdown",
  "schema": { "...": "JSON Schema generated from the zod schema" },
  "references": [{ "pointer": "/ref_id", "type": "markdown", "name": "savedObjectRef" }] }]
```

Markdown is tier 2 today. Its `transformOut` renames the legacy `hidePanelTitles`. It becomes tier 1 only with generic title conversion in the container.

Dashboard and canvas pay the larger cost. Their transform paths are synchronous today and must become async and batched, with a latency cost on every read that contains tier 2 panels. This is the hardest sync to async change on the server.

### expressions.registerFunction (14 server plugins)

All 14 are the expressions family. The interpreter calls `fn` once per pipeline step, so a callback per step would turn every step into a round trip. We specify the contract so an out-of-tree visualization could contribute a function, and we recommend these plugins stay in process.

### Share locators (13 server, 51 browser consumers)

Declaring a locator becomes data. Most `getLocation` functions build a path from params, so a path template with an encoding per parameter covers them. Locators that need code implement a `getLocation` callback in the caller's scope. Declarations also carry the time range pointers (`getTimeRange` and `setTimeRange` today), the params that go to sessionStorage when `state:storeInSessionStorage` is on, and a reserved `version` for param migrations.

`getRedirectUrl` is `/app/r?l=<id>&v=<version>&lz=<compressed JSON>` (or `p=<JSON>` uncompressed) with the space prefix. It stays a local synchronous helper and serves as the `href` while `getUrl` resolves. About 167 browser files call it. `navigateSync` (20 files) is fire and forget over `navigate`.

It does not fully fit the 2 most used locators. Dashboard reads a uiSetting, reads the destination dashboard as the user and writes app state to sessionStorage. The user-scoped callback and the host hash step cover that. Discover also uses the in-page profile registry, which no callback can reach. Short URLs migrate stored params through locator migrations. No production locator defines them today.

### rendering.addContext (48 browser plugins)

We invert the call. The plugin asks Kibana to render a node into an element, and Kibana wraps it in its providers and owns the React root. This is implemented as `rendering.render(node, element)`, which returns an unmount function.

```tsx
// before (watcher)
render(rendering.addContext(<KibanaContextProvider services={...}><App /></KibanaContextProvider>), element);
return () => unmountComponentAtNode(element);

// after
return sdk.rendering.render(<KibanaContextProvider services={...}><App /></KibanaContextProvider>, element);
```

Cost is 1 to 3 lines per call site. This still passes a live React node in the same page.

### Sync to async hard cases

| Case | Today | Catalog answer |
|---|---|---|
| Browser `uiSettings.get` during render | Synchronous read, 52 plugins | Implemented `get(key)` is async, for keys the manifest lists. Proposed 1.1 adds a synchronous `peek(key)` over values loaded before mount, plus `subscribe`. The synchronous read replacements are on `peek`, so they count as specified. |
| Browser capabilities, `getUrlForApp`, theme, locale | Synchronous getters | Implemented as synchronous module methods (`capabilities.get()`, `navigation.getUrlForApp()`, `theme.get()`, `i18n.locale`). |
| Browser license, feature flags, space, user | Observables and sync getters | Specified with the theme pattern, a synchronous `get()` plus `subscribe(callback)`. |
| Rule executor `alertsClient.report` | Synchronous, many calls per run | A local alerts client in the runtime answers from the tracked alerts snapshot and stages reports. Needs the alerting uuid change below. |
| Embeddable `transformIn` and `transformOut` | Synchronous in dashboard and canvas handlers | Tier 2 is 1 batched callback per type per container. |
| Locator `getUrl` in render | Async today, used as sync via `getRedirectUrl` | Local `getRedirectUrl` helper. |
| Data view field lookups | Methods on a class | Local read-only view over a spec. |

## Callback modules

### Connector types

`actions.connectorTypes@1` keeps the actions plugin and Task Manager in Kibana. The plugin owns what happens when a connector runs. The full contract is in `server/actions_connector_types.ts`. Its main points follow.

1. Kibana checks license, enabled types and authorization, decrypts secrets, validates `config`, `secrets` and `params`, and checks declared URL fields against `xpack.actions.allowedHosts`.
2. Kibana calls `execute` in a scope. The deadline is the task start plus the effective timeout minus a margin.
3. The plugin calls out through `http.outbound@1`. Kibana applies proxy, TLS and allowlist policy.
4. The plugin returns `{ status, data?, message?, retry? }`.

Failure mapping is identical to today. A returned error is recorded as a user error. `retry: false` stops, an epoch millis value retries at that time, and `true` or absent backs off. A thrown error retries unless `details.retry` is `false`. An unreachable plugin retries. A timeout is not retried. `_execute`, Workflows and Agent Builder calls are synchronous and do not retry.

The idempotency key is `executionKey`, the id of the `action_task_params` saved object, which is stable across retries of 1 action run. Kibana cannot supply it today. The task runner's `taskInfo` carries only the scheduled time and attempts. Adding `actionTaskParamsId` is about 10 lines in the actions plugin.

Decrypted secrets reach the plugin process in the execution input. They can leak through plugin logs, error messages and URLs that embed tokens. `http.outbound` redacts declared secret headers from its own logs. We propose secret references in `http.outbound@1.1` so the plugin never sees the value.

`http.outbound` defaults differ from the actions utilities in 2 places. It denies loopback, link-local and Kibana's own host unless the operator lists them, because a plugin process is less trusted than a connector in Kibana. It follows at most 5 redirects where axios follows 21. The `responseTimeout` floor, header stripping on cross-origin redirects and the 1mb response limit match today.

**Microsoft Teams** (`.teams`) is the first port.

| Candidate | Fit |
|---|---|
| Teams | 268 LOC. 1 secret (`webhookUrl`), 1 param (`message`), no config, no sub-actions, no OAuth. Uses the shared axios `request` helper, which maps onto `http.outbound`. Returns `Retry-After` only on a 200 with `ApplicationThrottled`. A 4xx returns no `retry`, so it is retried, as today. Gold license and 5 feature ids exercise the declaration. |
| Slack (webhook) | Calls `@slack/webhook` with its own proxy agents and renders templates with `renderParameterTemplates`. More to change. |
| Webhook | Config with headers, auth modes, certificates and SSL overrides. Too much surface for a first port. |
| PagerDuty | Sub-fields with dates and dedup keys. A good second port. |

11 stack connector types call `ensureUriAllowed` directly (14 with ServiceNow), and 14 sub-action connectors use `urlAllowListValidator`, so declarative URL fields cover a common pattern.

### Rule types

`alerting.ruleTypes@1` follows the same shape. The full contract is in `server/alerting_rule_types.ts`. Rule types are data. `executeRule` is 1 callback per run with params, state, timing and a tracked alerts snapshot. The runtime gives the executor a local synchronous alerts client that answers from the snapshot. Reports are staged with batched `reportAlerts` host calls and commit when the executor returns. The deadline is the task start plus the effective timeout (overrides, then `rules.run.timeout`, then the type value, then 5m) minus a reserve.

Today a timeout does not kill the executor. Cancel aborts searches and flips `shouldStopExecution()`, and with `cancelAlertsOnRuleTimeout` (the default) the framework skips persisting the run's alerts. Task Manager drops the returned state on timeout in both modes. The SDK matches that. We refuse `cancelAlertsOnRuleTimeout: false` in 1.0. Only the 8 security detection rule types set it, and supporting it needs an adapter change only.

Out of scope for 1.0 are the 8 `siem.*` detection types, `siem.notifications` and attack discovery (10 types). `.es-query` and `custom_threshold` need plugin-side porting first because they build search sources. About 34 other rule types fit once the uuid change lands.

### Framework changes the callback modules need

| Change | Why | Owner area | Size |
|---|---|---|---|
| Alerts client accepts a caller-supplied alert uuid on create and report, and rejects a mismatch | `report()` must return the uuid synchronously. 18 executor files read it. Today the framework assigns it. | ResponseOps (alerting) | S, about 30 lines |
| Actions task runner passes `actionTaskParamsId` in `taskInfo` | Per-action idempotency key | ResponseOps (actions) | S, about 10 lines |
| Async `renderParameterTemplates` in the alerting action scheduler | Connector param rendering as a callback. Until then 1.0 offers declarative templating only. | ResponseOps (alerting) | S |
| Capability switcher cache keyed by license, space and user | A remote switcher sits on every page load | Core | M |
| Async, batched embeddable transforms in dashboard and canvas | Tier 2 embeddables | Dashboards, Presentation | L |

## 1 SDK or several

We recommend 1 SDK made of independently versioned capability modules. Platform services expose the same module contract with tenant and identity explicit in the scope. Local utilities stay linked libraries.

The catalog supports that position on ownership, the wire and languages.

- 17 of 29 server modules are owned by Core or Security. The other 12 are owned by ResponseOps, Shared UX, Discover, Dashboards, Search ML and Agent Builder teams. Each team can ship a module minor on its own schedule because negotiation is per module.
- Every module uses the same scope token, error envelope, placement and path scheme (`/v1/<module>@<major>/<op>`).
- The serializability test passes for every non-live interface. Nothing in a server module requires TypeScript.

It strains in 2 places.

1. Linked libraries version with the runtime. Config, the logger, the `security.authz` actions builder, the data view read-only view and the locator redirect helper ship in the runtime. A fix there needs a runtime release. We accept that and keep linked code small.
2. Plugin-owned registries are half platform, half domain. `agentic.extensions` overlaps with Workflows and remotable, and `http.outbound` is generic but exists because connectors need it. These are the modules most likely to move between owners, and per-module versioning makes that cheap.

Browser and server modules for the same capability (licensing, spaces, identity, feature flags) have different shapes because the browser is same-page and synchronous where natural. We keep separate `browser.*` modules on the same `major.minor` scheme.

## Divergences from the implementation

The implementation branches are the source of truth for implemented shapes. The catalog restates them and records these proposals on top.

| Area | Implementation | Catalog proposal |
|---|---|---|
| licensing, identity, config | 1.0 ops and host info (`kibanaVersion`, `buildFlavor`, `dev`, `instanceId`) | 1.1 ops for feature usage, user profiles, audit and API keys. Host info adds base paths, server info and cloud facts. All marked specified. |
| savedObjects | 1.0 client and type declarations | `resolve`, `getTypes` and `encryptionError` on errors, marked specified |
| tasks | `ensureScheduled`, `removeIfExists`, `runSoon`, `run` callback | `schedule`, `get`, typed `fetch`, `bulkRemove`, `maxConcurrency`, JSON Schema params and state, marked specified |
| telemetry | Event types and `reportEvent` | Usage collectors, counters and `fetchUsage`, marked specified |
| elasticsearch | 1.1 with `as: taskUser` | `asSecondaryAuthUser` as a 1.2 candidate |
| browser http, notifications, chrome, navigation | 1.0 positional, synchronous where natural | 1.1 additions (info and error toasts, badge, help links, title reset, `navigateToUrl`, base path data members), marked specified |
| browser uiSettings | Async `get(key)` for manifest keys | 1.1 synchronous `peek`, `set` and `subscribe` |
| browser app manifest | `contributes.app` with id, title, icon, category, order, visibility | `keywords`, `deepLinks`, `capability` |
| browser licensing, featureFlags, spaces, identity, config | Not implemented | Specified with the theme pattern |

## Versioning and compatibility

These rules let a plugin ship out of band from Kibana. The deprecation window and skew targets are proposals. They need validation with release management and Core before we commit to them.

| Rule | Detail |
|---|---|
| Module version | `name@major.minor`, independent per module, on both server and browser. |
| Breaking change | A new major of that module only. Removing or renaming an op, adding a required param, or narrowing a result type is breaking. |
| Minor | Adds ops, optional params, result fields, contribution kinds or events. Each op carries `since`. |
| Negotiation | At registration. Same major, host minor at least the plugin's minor. |
| Unknown fields | Plugins and hosts ignore unknown fields. Hosts never send a field a plugin must understand to a plugin that declared an older minor. |
| Deprecation (proposed) | A host supports a module's previous major alongside the current one for the whole window. |
| Window (proposed) | 6 months on serverless. On stateful, the previous major stays for at least 2 stack minors after its successor ships. |
| Skew (proposed) | A plugin built against stack N runs on N-1 and N+1 when its module majors are supported there. |
| Callbacks | Kibana calls a callback with the shape of the minor the plugin declared. New callback fields are optional. |
| Errors | The error code list is closed per protocol version. New codes need a new protocol version, and plugins treat unknown codes as `internal_error`. |

## Naming

The catalog's module names (`savedObjects.client`, `browser.http`) map to remotable tokens with owner `core` and the module name as `name`, as the implementation does. The `owner` field in each spec is the GitHub team that maintains the module. It is metadata and is not part of the token.

## Relation to remotable and extensions

Remotable moves CPU-heavy code off Kibana's event loop inside the same build. Registry Extensions replace plugin dependencies for registries with manifest-declared extension points. The SDK is the versioned, language-neutral contract for code that ships and runs outside Kibana's build.

| SDK | Remotable (MVP design; prototype in elastic/kibana#309819) | Extensions (outdated draft of a since simplified design, elastic/kibana#306764) |
|---|---|---|
| Module `name@major.minor`, token owner `core` | `RemoteToken { owner, name, id }`, no version | Extension point id `owner.Point` |
| Host call | Capability bound with `core.remote.bind(token, factory)` | Owner's own API |
| Callback | Method on the remote module, through a lease | none |
| Scope token (request or background) | `lease.asScoped({ request })` / `lease.remote`, `RemoteScope.getRequest()` | none |
| Deadline and abort | `RemoteScope.getAbortSignal()` | none |
| Manifest permissions | `root.needs` (least privilege) | none |
| Manifest contributions | Future `contributions` with lazy modules | `extensions.contributes`, `toConstantValue` |
| Placement `in_process`, `child_process`, `url` | MVP backends `in_process`, `worker_thread` (`child_process` in the prototype only) | In process only |
| Version negotiation | Same-build `graphSignature` | none |
| Error envelope with closed codes | none yet | Per-contribution isolation |
| JSON only | JSON strings plus Cap'n Web capability stubs | Any value |

Cap'n Web adds promise pipelining and capability stubs. A stub can stand for a live object, which is convenient for same-build TypeScript and wrong for the SDK, because a stub has no versioned shape and no meaning outside JavaScript. We would let Cap'n Web carry SDK calls between TypeScript placements and keep stubs out of SDK signatures. Where a module needs a handle, it returns an id the next call passes back.

Convergence steps we suggest.

1. Name modules the way remotable names tokens, so a module and a token can be the same thing.
2. Add a version to tokens. `graphSignature` becomes the exact-match special case of module negotiation.
3. Merge `root.needs` and SDK permissions into 1 manifest declaration.
4. Use 1 scope model. Kibana resolves both scope ids to a stored request and never serializes it.
5. Make SDK contributions the `toConstantValue` case of Extensions, which needs Extensions to accept contributions from the manifest.
6. Leave workflow step execution, Agent Builder turns and Task Manager orchestration with remotable. `agentic.extensions` covers the out-of-process case only.

## What it would take

| Module | Effort | Owning area | Main risk |
|---|---|---|---|
| logging, config, http.routes, elasticsearch, licensing, identity, savedObjects, tasks, telemetry, featureFlags, contract | Done in the PoC (1.0 core) | Core, Security | Production hardening. The 1.1 proposals on these modules are M in total. |
| uiSettings | M | Core | Request-time values (`getValue({ request })`) and config-schema to JSON Schema conversion |
| features.privileges | M | Security | The RBAC contract as typed data, conditional registration |
| capabilities | M | Core | Switcher cache on the page-load path |
| spaces | S | Security | None beyond parity |
| security.authz | M | Security | Privilege action strings built locally must match Kibana's |
| encryptedSavedObjects | M | Security | Decrypted data crossing the boundary, partial update rule |
| actions.connectorTypes | L | ResponseOps | Secrets in callback bodies, outbound HTTP policy |
| alerting.ruleTypes | XL | ResponseOps | Alerts-as-data semantics under staged commits, the uuid change |
| alerting.rules | M | ResponseOps | Rules client surface is wide |
| agentic.extensions | L | Agent Builder | Confirmation prompts, model access and attachments, overlap with remotable |
| http.outbound | M | ResponseOps with Core | Allowlist defaults and secret references |
| inference | M | Search ML | Streaming needs a streaming transport |
| eventLog | S | ResponseOps | Write volume |
| share.locators | M | Shared UX | Browser-side custom locators |
| dataViews | L | Discover | Mutation call sites and pass-through consumers |
| embeddable.definitions | L | Dashboards | Dashboard and canvas transform paths become async |
| expressions.functions | Not recommended | Dashboards | Round trip per pipeline step |
| browser modules | L for the rework to the implemented shapes and the 1.1 proposals | Core, Shared UX | Synchronous `uiSettings` reads, live React exceptions |

Plugins that can never fit, and why.

- **The expressions and visualization family** (17 server plugins, more in the browser). Every pipeline step would become a round trip, and these plugins are Kibana's rendering core.
- **Contract providers** (94 server, 110 browser). Kibana's platform services and every plugin whose contract others call in process. They become hosts, platform-tier services or `contract` module providers before their consumers can move.
- **The largest solution servers** (securitySolution with 169 missing APIs, alerting with 98, nightshift investigations with 74, significant events with 54). Each misses at least 54 catalog APIs, most of them domain services. They split into smaller plugins first or stay in process.
- **Browser plugins that render into other plugins' React trees** (embeddables, UI actions, unified search bars, library-only component packages). They need shared React identity and synchronous composition that a process boundary removes.

We recommend specifying a browser `data@1` module, landing the 3 small ResponseOps framework changes, and porting the Teams connector next. Those steps test the riskiest parts of the catalog against real code.
