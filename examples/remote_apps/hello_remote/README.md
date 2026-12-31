# hello_remote

A small Kibana UI built and shipped outside the Kibana build. It is not a plugin: there is no `kibana.jsonc`, it imports nothing from Kibana except `@kbn/platform-sdk-browser/remote`, and Kibana's optimizer never sees it. The `remoteApps` plugin mounts it.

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

This writes `target/bundle.js`, its source map and `target/manifest.json`. The build is a plain Rspack config: the packages in the SDK's shared allowlist (`react`, `@elastic/eui`, `@emotion/react`) are mapped to the host's `window.__kbnSharedDeps__` globals and everything else is bundled. The manifest gets the module versions from `manifest.base.json`, a `shared` entry for each shared package the bundle imports, and a sha512 integrity value for every emitted file.

Environment variables:
- `HELLO_REMOTE_SHARED`: JSON map of package to the range you have tested, e.g. `'{"@elastic/eui":">=123.6.0 <125"}'`. Without it the range is `^<built version>`, which a Kibana with the next EUI major refuses (EUI ships about 1 major a month).
- `HELLO_REMOTE_OUT`: output directory.

## Run

```yaml
# kibana.yml
remoteApps.paths: ['/abs/path/to/examples/remote_apps/hello_remote/target']
```

`scripts/verify_in_kibana.js` drives a running Kibana with Playwright and checks the 14 behaviours above (`EXPECT=refused` for an incompatible remote, `BASE_PATH` and `SPACE` for other URL layouts).

## Building it in another repo

```sh
examples/remote_apps/hello_remote/scripts/prove_independence.sh [work dir outside the repo]
```

packs `@kbn/platform-sdk-browser` into a tarball, copies this example's sources to the work dir, writes a `package.json` and `tsconfig.json`, installs with plain npm from the public registry, type checks and builds. A separate repo needs the same: the SDK package (published, or the tarball) plus `@rspack/core`, `semver`, `react`, `react-router-dom`, `@elastic/eui`, `@emotion/react`, and `react-dom` and TypeScript 5 to satisfy EUI's peer dependencies.
