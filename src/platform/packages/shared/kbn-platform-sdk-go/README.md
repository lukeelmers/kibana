# Platform SDK runtime for Go (PoC)

The plugin side of the platform SDK contract in Go, written from `../kbn-platform-sdk/README.md` and `../kbn-platform-sdk/spec/`. A Go plugin is an ordinary binary: Kibana spawns it (`command` placement or a remote with `command`) or reaches it at a `url`.

Standard library only. Needs Go 1.27 (`encoding/json/v2`: case-sensitive names, duplicate names rejected).

| Path | Contents |
| --- | --- |
| `platformsdk/` | Process contract (`Run`), authentication, init and negotiation (per Kibana instance), scoped callbacks with deadlines and aborts, logging (stdout or host transport), host clients for every implemented module, error envelope |
| `examples/notes/` | A stateful plugin with no Kibana shell: saved objects CRUD, a recurring task, telemetry, a feature flag, host-validated routes |

## Writing a plugin

```go
//go:embed manifest.json
var manifestJSON []byte

manifest, _ := platformsdk.ParseManifest(manifestJSON)
platformsdk.Run(&platformsdk.Plugin{
	Manifest: manifest,
	Routes:   map[string]platformsdk.RouteHandler{"list": list},
	Tasks:    map[string]platformsdk.TaskRunner{"myPlugin:sync": sync},
})
```

## Releases and the manifest file

A release is the binary plus its `manifest.json`, shipped together. Kibana reads the manifest file at start (`manifestPath` on a `url` or `command` placement, or on a remote) and registers everything from it, so a new release never needs a Kibana build with a copy of it. At connect, Kibana compares the process's `GET /v1/manifest` with the file by hash; another hash is refused with `503 incompatible` (`details.reason: manifest_mismatch`) and retried every 30 s, so deploying the matching binary recovers without a Kibana restart. A changed manifest (new routes, types, tasks) still needs a Kibana restart.

- Embed the file in the binary (`go:embed`) and ship the same file next to it. The examples have `-print-manifest` (write the release's file) and `-print-manifest-hash`.
- `platformsdk.ManifestHash` is the identity Kibana uses (`sha256:` of the canonical JSON); the process logs it at start, and `GET /internal/platform_sdk/plugins` shows the hash Kibana loaded. Record it with the release.
- `x-` fields (top level and `contributes`) are allowed for tooling and are part of the hash.

Handlers get a `*Scope`. Host calls go through it (`scope.SavedObjects()`, `scope.AsCurrentUser()`, `scope.Tasks()`, `scope.ReportEvent`, `scope.BoolFlag`, `scope.Log`) and are bound to the scope: they fail once the callback returned, its deadline passed or Kibana closed the connection.

Errors from host calls are `*platformsdk.Error`; switch on `Code`. Saved objects outcomes (not found, conflict, forbidden) are `*platformsdk.SavedObjectsError`.

Task state versions: a task type that declares `stateSchemaVersion` gets the version its state was stored at in `run.StateSchemaVersion()` (0 for state stored before versioning). Migrate older state and return it; the runtime answers with the declared version, and refuses a run that keeps older state unmigrated (Kibana would tag it with the declared version).

Contract methods return a `*platformsdk.ContractError` (status, message, optional code) or a `*platformsdk.SavedObjectsError`; both reach the shell as `500 internal_error` with `details.status` (and `details.code`), and the shell rethrows them with that status.

Forward compatibility: unknown fields in envelopes and host responses are ignored, unknown error codes become `internal_error`, and module clients refuse an operation of a major the manifest does not need before calling the host (the host would answer `403`).

## Outages

While the plugin process is down or restarting, Kibana answers its routes at once with `503` and `retry-after: 1` (fail fast); it does not queue requests. Task runs that never reached the plugin are rescheduled without using an attempt. A plugin needs no retry logic of its own for this.

## Test

```sh
go vet ./... && go test -race ./...
```

`platformsdk` tests run the server against a fake host, including hostile host and hostile client cases. The manifest tests read `spec/examples` (valid manifests and every wire example).

## Conformance kit

The SDK's kit (`../kbn-platform-sdk/scripts/check_plugin.mjs`) checks a running plugin against the protocol rules that matter across Kibana versions, with a mock host. It needs Node 18+ and the `spec/` folder, nothing from Go. Run it against the built binary and the release's manifest file:

```sh
go build -trimpath -o bin/notes ./examples/notes
SECRET=$(openssl rand -hex 24)
KBN_SDK_SECRET=$SECRET KBN_SDK_LISTEN_PORT=4712 ./bin/notes & PID=$!
node ../kbn-platform-sdk/scripts/check_plugin.mjs --url http://127.0.0.1:4712 --secret "$SECRET" \
  --manifest examples/notes/manifest.json --spec ../kbn-platform-sdk/spec
kill $PID
```

It exits 0 when every check passes. Every declared route is invoked once against the mock host; list routes that must not run in `--skip-routes`. For each Kibana line a release supports, run it again with that line's `spec/` folder.
