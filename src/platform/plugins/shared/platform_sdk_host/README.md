# platformSdkHost

Hosts plugins built on `@kbn/platform-sdk`: registers their routes from manifest data, serves the plugin to host API, and runs each plugin in process, in a supervised child process, or as a separately started service (PoC).

The contract, wire protocol and security model are documented in `src/platform/packages/shared/kbn-platform-sdk/README.md`. This plugin is the only place where the SDK touches Kibana core.

## Registering a plugin

A ported Kibana plugin keeps a thin `server/plugin.ts` shim:

```ts
setup(core: CoreSetup, { platformSdkHost }: { platformSdkHost: PlatformSdkHostSetup }) {
  platformSdkHost.registerPlugin({
    manifest,                                        // plain data
    load: async () => (await import('./sdk_plugin')).plugin, // in_process placement
    entry: require.resolve('./process_entry'),       // child_process placement
    config: this.initContext.config.get(),
    logger: this.initContext.logger.get(),
  });
}
```

A plugin with no Kibana plugin shell (any language) is declared in `kibana.yml`:

```yaml
platformSdkHost.remotes:
  - manifestPath: /path/to/manifest.json
    url: http://127.0.0.1:4000
    secret: <at least 32 characters, also given to the service>
```

## Configuration

```yaml
platformSdkHost:
  placement:
    grokdebugger: child_process          # in_process (default) | child_process | { url, secret }
  hostApi:
    host: 127.0.0.1                      # plugin to host API listener, not Kibana's public server
    port: 0                              # ephemeral
  childProcess:
    startupTimeout: 60s
    maxRestarts: 10
  requestReadyTimeout: 30s
```

## Layout

- `server/routes.ts`: route registration from the manifest and the per-request scope handling
- `server/scopes.ts`: scope store (scope id to `KibanaRequest`, abort on close)
- `server/host_api/`: host API dispatcher (module adapters) and its HTTP listener
- `server/backends/`: `in_process`, `child_process`, `url`
