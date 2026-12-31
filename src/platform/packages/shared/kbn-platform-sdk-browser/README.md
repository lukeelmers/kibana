# @kbn/platform-sdk-browser

The browser contract between Kibana and a **remote app**: a UI bundle that is built outside the Kibana build (possibly in another repo) and mounted inside Kibana by the `remoteApps` plugin.

This package has no imports from Kibana core or plugins (enforced by `no-restricted-imports` in `.oxlint/restricted_imports.mts`). A remote bundles the parts it uses (`defineRemoteApp`, types); the host uses the rest (`satisfies`, `validateManifest`).

## SDK modules

The SDK is a set of independently versioned capability modules. A remote lists the integer major version of each module it needs in its manifest, and the host builds an SDK object with exactly those majors. A host can implement several majors of one module at once, so a module can make breaking changes without breaking remotes written against the previous major.

| Module | Members |
| --- | --- |
| `http@1` | `fetch(path, { method, query, body, headers, version })`, `get(path, options)`, `post(path, body, options)`, `prependBasePath(path)` |
| `notifications@1` | `success({ title, text })`, `warning(...)`, `danger(...)` |
| `chrome@1` | `setBreadcrumbs([{ text, href }])`, `setDocTitle(title)` |
| `navigation@1` | `appBasePath`, `navigateToApp(appId, { path })`, `getUrlForApp(appId, { path, absolute })` |
| `capabilities@1` | `get()` (snapshot) |
| `uiSettings@1` | `get(key)` (async) |
| `i18n@1` | `locale` (translating strings is up to the remote) |
| `theme@1` | `get()`, `subscribe(callback)` returning an unsubscribe function |
| `rendering@1` | `render(node, element)` returning an unmount function |

Every member takes and returns plain data or promises. There are no Observables, class instances or core types.

## Known exceptions: live objects

These cannot be plain data while the remote runs in the same page as Kibana. They are the parts that would need a redesign if remotes moved into an iframe or a worker.

- `params.element` (mount params): the DOM element to render into.
- `params.history` (mount params): a history v4 object scoped to the app, for react-router v5.
- `rendering.render(node, element)`: takes a React node, so the remote and the host must share one React instance. It wraps the node in the host's context providers (EUI theme, i18n, error boundary), which is how the remote follows dark mode without importing core.

## Manifest

A remote build emits `manifest.json` next to its bundle. See `RemoteAppManifest` and `remoteAppManifestJsonSchema` in `src/manifest.ts`.

```json
{
  "id": "helloRemote",
  "version": "1.0.0",
  "title": "Hello remote",
  "sdk": { "requires": { "http": 1, "notifications": 1, "chrome": 1, "navigation": 1, "theme": 1, "rendering": 1 } },
  "shared": { "react": "^18.2.0", "@elastic/eui": "^124.1.0", "@emotion/react": "^11.14.0" },
  "app": { "id": "helloRemote", "title": "Hello remote", "euiIconType": "globe", "category": "kibana" },
  "bundle": { "entry": "bundle.js" }
}
```

## Entry contract

The host installs `window.__kbnRemoteApps__` before it loads a bundle. The bundle registers itself when it is evaluated:

```ts
import { defineRemoteApp } from '@kbn/platform-sdk-browser';

defineRemoteApp('helloRemote', {
  mount(sdk, { element, history }) {
    return sdk.rendering.render(<App sdk={sdk} history={history} />, element);
  },
});
```

## Shared dependencies

`src/shared_dependencies.json` is the allowlist of packages a remote must not bundle and instead takes from the host page (`window.__kbnSharedDeps__`), because they hold state that must exist once per page:

| Package | Why it is shared |
| --- | --- |
| `react` | Hooks and context only work with one React instance; `rendering.render` passes React nodes across the boundary. |
| `@elastic/eui` | Theme context, portals and focus management live in the host's EUI provider. |
| `@emotion/react` (+ `jsx-runtime`, `jsx-dev-runtime`) | EUI styles and the remote's `css` props must use the host's emotion cache and theme. |

Everything else, including routing (`react-router-dom`) and any `@kbn/*` helper code, is bundled into the remote. The list and the version ranges a remote declares for it are the compatibility contract: `satisfies(manifest, host)` compares them with the exact versions the host ships and the SDK majors it implements.
