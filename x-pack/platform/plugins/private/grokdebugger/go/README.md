# Grok Debugger server plugin in Go (PoC)

The Grok Debugger server plugin as a Go binary that Kibana spawns and supervises (`command` placement), or reaches at a `url`. It was written from the contract in `src/platform/packages/shared/kbn-platform-sdk/` (`README.md` and `spec/`) and uses the Go runtime in `src/platform/packages/shared/kbn-platform-sdk-go`.

| Path | Contents |
| --- | --- |
| `grok/` | The plugin: `manifest.json` (must equal `../server/platform_sdk_manifest.json`), the simulate handler, Elasticsearch error mapping |
| `cmd/grokdebugger/` | `main` |

Kibana validates the request body itself (`hostValidation`), so the plugin only decodes it.

## Run

```sh
go build -trimpath -o bin/grokdebugger ./cmd/grokdebugger
node scripts/kibana --dev \
  --platformSdkHost.placement.grokdebugger.command=$PWD/bin/grokdebugger
```

Kibana starts the binary, waits for its readiness line, restarts it if it exits (500 ms to 30 s backoff) and stops it with Kibana. While it is down or restarting, the route answers `503` with `retry-after: 1` at once (fail fast).

To run it yourself instead, start it with `KBN_SDK_SECRET=<at least 32 characters> KBN_SDK_LISTEN_PORT=4640` and use `--platformSdkHost.placement.grokdebugger.url=http://127.0.0.1:4640` with `.secret=<same secret>`.

`-manifest <path>` serves another manifest (for `platformSdkHost.remotes` and version tests). `-print-manifest` prints the embedded one.

## Test

```sh
go vet ./... && go test -race ./...
```

The Scout suite `test/scout_platform_sdk_go` runs against Kibana with the `platform_sdk_go` server config set, which spawns `go/bin/grokdebugger` (or `SCOUT_PLATFORM_SDK_GROKDEBUGGER_COMMAND`). Build the binary first.
