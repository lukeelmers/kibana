# remoteApps

Mounts **remote apps** (UI bundles built outside the Kibana build) as Kibana applications. The contract a remote is written against lives in `@kbn/platform-sdk-browser`.

```yaml
# kibana.yml
remoteApps.paths: ['/path/to/hello_remote/target']  # directories with manifest.json and the bundle
remoteApps.allowIncompatible: false                 # true mounts incompatible remotes anyway, for skew testing
```

How it works:

- The server reads and validates each `manifest.json` at startup, serves the bundle directory from `/remote_apps/bundles/<id>/<version>/` (same origin, so no CSP change; immutable caching in production) and injects the manifests plus the versions of the shared dependencies it ships into the page through the read-only `remoteApps:registry` UI setting.
- The browser registers one application per manifest during setup, from manifest data alone. The bundle is fetched the first time the app is mounted.
- On mount it checks the remote with `satisfies`, loads the script, builds the SDK from `CoreStart` (`public/create_sdk.ts`, the only code that knows both the SDK and core) and calls the remote's `mount`. Incompatible remotes and load or mount failures render an error page inside the app.

The example remote is in `examples/remote_apps/hello_remote`.
