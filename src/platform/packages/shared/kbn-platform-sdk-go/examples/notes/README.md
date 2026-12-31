# goNotes: a stateful Go plugin

Notes stored as saved objects, with no Kibana shell. Kibana registers everything from `manifest.json` before the process starts:

- saved object type `go-notes-note` (model versions 1 and 2, `mappings_addition`)
- routes under `/api/goNotes`, validated by Kibana (`hostValidation`)
- task type `goNotes:archive`, scheduled every `archiveInterval` at start; it archives notes not updated for `staleAfter`, in every space, as the plugin's internal user (`savedObjects.internalUser`). Its state is at `stateSchemaVersion` 2; the run migrates state stored by 1.0.0 (unversioned)
- telemetry event `go_notes_archive_run`
- feature flag `goNotes.archive.enabled` (archiving is skipped when it is off)

CRUD runs as the current user, so Kibana's security applies: a user without access to the type gets `403`.

## Run

```sh
go build -trimpath -o bin/notes ./examples/notes   # from kbn-platform-sdk-go
```

The release is `bin/notes` and `manifest.json` (`bin/notes -print-manifest` writes it). Kibana reads the manifest from `manifestPath`; deploying another binary with the same manifest needs no Kibana restart.

```yaml
platformSdkHost:
  remotes:
    - manifestPath: <repo>/src/platform/packages/shared/kbn-platform-sdk-go/examples/notes/manifest.json
      command: <repo>/src/platform/packages/shared/kbn-platform-sdk-go/bin/notes
      allowPermissions: [savedObjects.internalUser]
      config: { archiveInterval: 1h, staleAfter: 720h }
```

```sh
curl -u elastic:changeme -H kbn-xsrf:1 -H content-type:application/json \
  localhost:5601/api/goNotes/notes -d '{"title":"hello"}'
```
