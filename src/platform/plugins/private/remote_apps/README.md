# remoteApps

Mounts **remote apps** (UI bundles built outside the Kibana build) as Kibana applications. The contract a remote is written against lives in `@kbn/platform-sdk-browser`; its README has the manifest, the SDK modules and the versioning rules.

```yaml
# kibana.yml
remoteApps.paths: ['/abs/path/to/hello_remote/target']  # default []; absolute directories, each with manifest.json and the files it lists
remoteApps.allowIncompatible: []                         # remote ids to mount even when negotiation fails
```

With no paths, or no usable remote, the plugin does nothing: no route, no UI setting, no browser registration.

## Trust model

A remote is trusted code. It runs in the Kibana page with the signed-in user's full session and can do anything that user can do in Kibana. The SDK gives it a stable contract across Kibana versions, not isolation. `remoteApps.paths` is therefore an operator-only allowlist with the same weight as installing a plugin.

What this plugin enforces so mistakes and tampering fail closed:
- **Manifests** are validated on the server and again in the browser with the same validator and JSON schema.
- **Files**: each listed file must be a regular file directly inside the remote's directory (after resolving symlinks), with an allowlisted extension and a matching sha512 integrity value. Anything else disqualifies the remote at startup. Files are read once into memory (at most 32 MB per remote). The bundle route serves only listed files, with a fixed content type and `nosniff`. Everything else is `404`.
- **URLs** carry a build id derived from the integrity values: `/remote_apps/bundles/<id>/<version>/<buildId>/<file>`, served `private, max-age=31536000, immutable` in production. The browser loads the entry with `integrity` and builds the URL from the server base path (no space prefix).
- **Registry channel**: the browser learns the remotes from the `remoteApps:registry` UI setting. Its default is the server-computed registry and its schema accepts only that exact value, so `POST /internal/kibana/settings` and saved object imports cannot change it (a stored value fails validation and core ignores it on read). The browser reads only the server default (`.value`), ignores any user value, and validates every manifest again.
- **Mount lifecycle**: each mount gets its own SDK instance; unmount revokes it (calls reject with `scope_closed`, subscriptions close, render roots unmount, in-flight requests abort). The global `window.__kbnRemoteApps__` is non-writable, and a bundle may only define the remote it was loaded for, synchronously.

`allowIncompatible` blast radius: only the listed remotes, only their own app page. A listed remote mounts with the modules this Kibana serves and the shared packages it ships; a missing module is simply absent from its SDK, and an EUI API mismatch shows up as a render error inside that app (caught by the host's error boundary) or as wrong styling. Other apps are unaffected unless the remote's code itself touches global state, which nothing prevents.

## How it works

1. Server setup: read and validate each manifest and its files, register the bundle route and the `remoteApps:registry` setting.
2. Browser setup: read the registry, validate each manifest, register 1 application per manifest from manifest data alone.
3. First mount: `negotiate` against this Kibana's descriptor (protocol, module versions from `public/host_modules.ts`, shared package versions taken from the shared packages compiled into the page). Incompatible remotes get an error page that lists every reason. Otherwise the bundle is loaded, a per-mount SDK is built from `CoreStart` (`public/create_sdk.ts`, the only code that knows both the SDK and core) and the remote's `mount` is called.

## Core changes this needs to be first-class

1. Register apps from data at setup: let a plugin hand core application manifests (or let core read them itself), including after setup, instead of smuggling them through a UI setting.
2. Publish the shared singleton contract with versions in the page, owned by core, with a stated EUI compatibility window.
3. Implement and deprecate SDK module versions in core.
4. Serve non-plugin bundles from core with CDN support.
5. Signed manifests or an installer allowlist beyond `kibana.yml`.

The example remote is in `examples/remote_apps/hello_remote`.
