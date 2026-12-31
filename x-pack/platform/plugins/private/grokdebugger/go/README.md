# Grok Debugger server plugin in Go (PoC)

The Grok Debugger server plugin as a standalone Go service that Kibana reaches through the platform SDK `url` placement. It was written from the contract in `src/platform/packages/shared/kbn-platform-sdk/` (`README.md` and `spec/`) and answers every grokdebugger request with the same status, headers and body as the TypeScript plugin.

Standard library only.

| Path | Contents |
| --- | --- |
| `platformsdk/` | Reusable plugin side of the contract: process contract, authentication, init and version negotiation, scoped callbacks with deadlines and aborts, host API client (Elasticsearch, licensing, identity, logging), error envelope |
| `grok/` | The plugin: `manifest.json` (must deep-equal `../server/manifest.ts`), body validation matching `@kbn/config-schema` messages, the simulate handler, Elasticsearch error mapping |
| `cmd/grokdebugger/` | `main` |

## Run

```sh
go build -o grokdebugger ./cmd/grokdebugger
KBN_SDK_SECRET=<at least 32 characters> KBN_SDK_LISTEN_PORT=4640 ./grokdebugger
```

Then start Kibana with the same secret:

```sh
node scripts/kibana --dev \
  --platformSdkHost.placement.grokdebugger.url=http://127.0.0.1:4640 \
  --platformSdkHost.placement.grokdebugger.secret=<same secret>
```

The service and Kibana can start in any order and restart independently. While the service is down, the route answers `503`.

`-manifest <path>` serves another manifest (for `platformSdkHost.remotes` and version tests). `-print-manifest` prints the embedded one.

## Test

```sh
go vet ./... && go test ./...
```

`platformsdk` tests run the server against a fake host. The manifest tests read the contract's example manifests from `spec/examples`.
