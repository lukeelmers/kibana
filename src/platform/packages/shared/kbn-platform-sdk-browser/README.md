# @kbn/platform-sdk-browser

The browser contract between Kibana and a **remote app**: a UI bundle that is built outside the Kibana build (possibly in another repo) and mounted inside Kibana by the `remoteApps` plugin.

This package imports nothing from Kibana core or plugins (enforced by `no-restricted-imports` in `.oxlint/restricted_imports.mts`). It has 2 entry points:

| Entry | Used by | Contents | Runtime dependencies |
| --- | --- | --- | --- |
| `@kbn/platform-sdk-browser/remote` | remotes | module types, `defineRemoteApp`, `PlatformSdkError`, error codes | none |
| `@kbn/platform-sdk-browser` | the host | everything above plus `validateManifest`, `negotiate`, version helpers, `SHARED_DEPENDENCIES` | `semver` |

## Trust model

**A remote is trusted code.** It runs in the Kibana page, in the same JavaScript realm as Kibana, with the signed-in user's full session: it can call any Kibana or Elasticsearch API that user can, read the DOM and change it. The SDK is a **compatibility contract**: it decides which APIs a remote can rely on across Kibana versions. It is not an isolation or permission boundary, and nothing in it stops a remote from reaching around it (e.g. calling `fetch` directly). Install only remotes you would install as Kibana plugins.

What the host does enforce, as defence in depth and to fail closed on mistakes:
- Only an operator can add a remote (`remoteApps.paths` in `kibana.yml`). The list of remotes reaches the browser through a value only the Kibana server can set.
- Every manifest is validated against `spec/manifest.schema.json` on the server and again in the browser.
- Every file is listed in the manifest with a sha512 integrity value. The server refuses a remote whose files do not match and serves only the listed files; the browser loads the entry script with `integrity`.
- Each mount gets its own SDK instance, revoked when the remote unmounts. Calls after that reject with `scope_closed`.
- A bundle may only define the remote it was loaded for, synchronously while it is evaluated.

## Versioning and negotiation

Same scheme and field names as the server platform SDK (`@kbn/platform-sdk`):

- **Protocol** (`protocol: 1`) covers the entry contract: how a bundle is loaded, `defineRemoteApp`, mount and unmount. It changes rarely.
- **Module versions** (`"<major>.<minor>"`) cover each SDK module. A minor adds things; a major breaks them. A host may serve several majors of a module side by side. A remote lists what it was built against in `needs`, e.g. `{ "http": "1.0" }`. A need is satisfied by a served version with the same major and an equal or higher minor.
- **Shared packages** (`shared`) are semver ranges on the singletons the remote takes from the page (below). This part has no server equivalent.

`negotiate(manifest, host)` checks all 3 and returns either the version used for each module or every reason it failed, worded for an administrator ("remote needs http@1.4, this Kibana serves http@1.3 (this Kibana is too old for it)"). It never throws, and looks up names with own-key checks only, so `constructor` or `__proto__` as a module or package name is simply missing.

`PlatformSdkFor<typeof manifest['needs']>` types the SDK with exactly the declared modules; a module the remote did not declare is absent from the type and from the object.

## SDK modules (all `1.0`)

| Module | Members |
| --- | --- |
| `http` | `fetch(path, { method, query, body, headers, version })`, `get`, `post`, `prependBasePath(path)`. Request headers are limited to `accept` and `content-type`. Rejects with `PlatformSdkError` (`details.body` holds the response body). |
| `notifications` | `success({ title, text })`, `warning(...)`, `danger(...)` |
| `chrome` | `setBreadcrumbs([{ text, href }])`, `setDocTitle(title)` |
| `navigation` | `appBasePath`, `navigateToApp(appId, { path })`, `getUrlForApp(appId, { path, absolute })` |
| `capabilities` | `get()` (snapshot) |
| `uiSettings` | `get(key)`, only for keys listed in the manifest's `uiSettings` (others resolve to `undefined`) |
| `i18n` | `locale` (translating strings is up to the remote) |
| `theme` | `get()`, `subscribe(callback)` returning an unsubscribe function |
| `rendering` | `render(node, element)` returning an unmount function |

Errors are `PlatformSdkError { code, message, statusCode?, details? }`, the same shape as the server SDK's error envelope. The host creates them with its own copy of this package, so switch on `code`; `instanceof` across the remote boundary is not reliable.

## Live objects

These cannot be plain data while the remote runs in the Kibana page. They are exactly what an iframe or worker design would have to replace with messages or a remote-rendered tree:

| Object | Where | Why |
| --- | --- | --- |
| `element: HTMLElement` | mount params | the remote renders into the host page's DOM |
| `history` (`RemoteAppHistory`, history v4 compatible) | mount params | routing drives the host URL and follows host navigation; react-router v5 needs an instance |
| `node: ReactNode` | `rendering.render(node, element)` | the host wraps the node in its EUI theme, i18n and error boundary providers, so remote and host must share 1 React instance |
| the SDK object | `mount(sdk)` | its members are closures over Kibana core in the page |
| callbacks | `theme.subscribe(callback)`, the `unmount` function | called across the boundary |

## Manifest

`spec/manifest.schema.json` is the normative definition (JSON Schema 2020-12). `validateManifest` interprets it with a small built-in interpreter (Kibana forbids runtime code generation, so there is no Ajv at runtime) and adds the cross-field rules the schema cannot express: the entry must be a listed `.js` file, and every `shared` value must be a valid semver range with a real lower bound. `spec/examples/{valid,invalid,invalid_semantic}` are run through both this validator and Ajv (`scripts/check_spec.js`, `integration_tests/spec.test.ts`) so they cannot drift.

```json
{
  "id": "helloRemote",
  "version": "1.0.0",
  "protocol": 1,
  "title": "Hello remote",
  "needs": { "http": "1.0", "notifications": "1.0", "chrome": "1.0", "navigation": "1.0", "i18n": "1.0", "theme": "1.0", "rendering": "1.0" },
  "contributes": { "app": { "id": "helloRemote", "title": "Hello remote", "euiIconType": "globe", "category": "kibana" } },
  "shared": { "@elastic/eui": ">=123.6.0 <125", "@emotion/react": "^11.14.0", "react": "^18.2.0" },
  "bundle": { "entry": "bundle.js", "files": { "bundle.js": "sha512-...", "bundle.js.map": "sha512-..." } }
}
```

File names are plain names (no directories, no `..`, no leading dot) with an allowlisted extension (`.js`, `.css`, `.map`, `.woff2`, `.png`).

## Entry contract

The host installs a non-writable `window.__kbnRemoteApps__` before it loads a bundle. The bundle must register itself synchronously while it is evaluated, for the id it was loaded for:

```ts
import { defineRemoteApp } from '@kbn/platform-sdk-browser/remote';
import manifest from '../manifest.base.json';

defineRemoteApp(manifest, {
  mount(sdk, { element, history }) {
    return sdk.rendering.render(<App sdk={sdk} history={history} />, element);
  },
});
```

`mount` may return a promise. It must return (or resolve to) an unmount function.

## Shared packages and EUI

`src/shared_dependencies.json` lists the packages a remote must not bundle and instead takes from the page (`window.__kbnSharedDeps__`), because they hold state that must exist once per page:

| Package | Why it is shared |
| --- | --- |
| `react` | hooks and context need 1 React instance; `rendering.render` passes React nodes across the boundary |
| `@elastic/eui` | theme context, i18n tokens, portals and focus management live in the host's EUI provider |
| `@emotion/react` (+ `jsx-runtime`, `jsx-dev-runtime`) | EUI styles and the remote's `css` props use the host's emotion cache and theme |

**EUI ships about 1 major version a month** (Kibana main went from 111.1.0 to 124.1.0 during 2026, 13 majors, 8 of them since July). A remote that declares `^<built version>` for EUI is therefore refused by the next Kibana within weeks, and by older Kibanas immediately. A remote should declare the range it has actually tested, e.g. `>=123.6.0 <125`, and the default stays strict: Kibana mounts a remote only if the version it ships is inside that range. `remoteApps.allowIncompatible` is the operator's escape hatch for named remotes.

## Differences from the server platform SDK

Kept on purpose:
- No wire protocol. SDK calls are in-page function calls, so there is no envelope, no secret and no scope token. The error shape matches the envelope's `error` object.
- A remote's SDK lives for 1 mount (revoked at unmount with `scope_closed`) instead of per callback with a deadline.
- Manifest fields: `title`, `shared`, `bundle` and `uiSettings` exist only here; `permissions`, `events`, `config` and `extensions` exist only on the server. `contributes` holds an `app` here and routes, saved object types, tasks and so on there.
- The module catalog is different (UI capabilities here, server capabilities there).
- Shared package ranges have no server equivalent.

Remaining divergences that are not deliberate:
- Error codes are a subset of the server list, defined separately instead of imported.
- The version pattern here is stricter (a prerelease or build identifier may not be empty, e.g. `1.0.0-..` is refused here and accepted by the server schema).
- The schema interpreter is a copy of the server one rather than a shared package.
- `negotiate` here also takes shared packages, so its result type has extra fields.

## Building outside the Kibana repo

```sh
node src/platform/packages/shared/kbn-platform-sdk-browser/scripts/pack.js [outDir]
```

compiles the package to CommonJS plus `.d.ts` and writes an npm tarball (about 19 KB). `examples/remote_apps/hello_remote/scripts/prove_independence.sh` builds the example remote in a temp dir against that tarball and public npm packages only.
