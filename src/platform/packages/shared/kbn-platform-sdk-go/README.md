# Platform SDK runtime for Go (PoC)

The plugin side of the platform SDK contract in Go, written from `../kbn-platform-sdk/README.md` and `../kbn-platform-sdk/spec/`. A Go plugin is an ordinary binary: Kibana spawns it (`command` placement or a remote with `command`) or reaches it at a `url`.

Standard library only. Needs Go 1.27 (`encoding/json/v2`: case-sensitive names, duplicate names rejected).

| Path | Contents |
| --- | --- |
| `platformsdk/` | Process contract (`Run`), authentication, init and negotiation (per Kibana instance), scoped callbacks with deadlines and aborts, logging (stdout or host transport), host clients for every implemented module, error envelope |
| `examples/notes/` | A stateful plugin with no Kibana shell: saved objects CRUD, a recurring task, telemetry, a feature flag, host-validated routes |

## Writing a plugin

```go
manifest, _ := platformsdk.ParseManifest(manifestJSON) // the same file Kibana registers
platformsdk.Run(&platformsdk.Plugin{
	Manifest: manifest,
	Routes:   map[string]platformsdk.RouteHandler{"list": list},
	Tasks:    map[string]platformsdk.TaskRunner{"myPlugin:sync": sync},
})
```

Handlers get a `*Scope`. Host calls go through it (`scope.SavedObjects()`, `scope.AsCurrentUser()`, `scope.Tasks()`, `scope.ReportEvent`, `scope.BoolFlag`, `scope.Log`) and are bound to the scope: they fail once the callback returned, its deadline passed or Kibana closed the connection.

Errors from host calls are `*platformsdk.Error`; switch on `Code`. Saved objects outcomes (not found, conflict, forbidden) are `*platformsdk.SavedObjectsError`.

## Outages

While the plugin process is down or restarting, Kibana answers its routes at once with `503` and `retry-after: 1` (fail fast); it does not queue requests. Task runs that never reached the plugin are rescheduled without using an attempt. A plugin needs no retry logic of its own for this.

## Test

```sh
go vet ./... && go test -race ./...
```

`platformsdk` tests run the server against a fake host, including hostile host and hostile client cases. The manifest tests read `spec/examples` (valid manifests and every wire example).
