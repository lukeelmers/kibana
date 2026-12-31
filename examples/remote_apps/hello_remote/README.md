# hello_remote

A small Kibana UI built and shipped outside the Kibana build. It is not a plugin: there is no `kibana.jsonc`, it imports nothing from Kibana except the `@kbn/platform-sdk-browser` contract, and Kibana's optimizer never sees it. The `remoteApps` plugin mounts it.

What it shows:

- 2 views with client-side routing (bundled `react-router-dom` on the host's scoped history)
- a call to `GET /api/status` through `sdk.http`
- success, warning and danger toasts through `sdk.notifications`
- breadcrumbs and the document title through `sdk.chrome`
- EUI components and `css` props that follow the host's light or dark mode

## Build

```sh
node examples/remote_apps/hello_remote/build.js
```

This writes `target/bundle.js` and `target/manifest.json`. The build is a plain Rspack config in `build.js`: the packages in the SDK's shared dependency allowlist (`react`, `@elastic/eui`, `@emotion/react`) are mapped to the host's `window.__kbnSharedDeps__` globals and everything else is bundled. The manifest declares the SDK module majors the app uses (`manifest.base.json`) and a `^` range on the exact version of each shared package it was built against.

## Run

```yaml
# kibana.yml
remoteApps.paths: ['examples/remote_apps/hello_remote/target']
```

## Moving it to another repo

Copy this directory and add a `package.json` with `@rspack/core`, `react`, `react-router-dom`, `@elastic/eui`, `@emotion/react` and `@kbn/platform-sdk-browser` (once it is published) as dependencies, at versions inside the ranges the target Kibana ships. `build.js` uses no Kibana build tooling.
