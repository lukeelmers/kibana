/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

// Command notes is a small stateful platform SDK plugin with no Kibana shell: notes stored as saved
// objects, CRUD routes validated by Kibana, and a recurring task that archives stale notes.
//
// Run it as a remote; Kibana spawns and supervises it:
//
//	platformSdkHost.remotes:
//	  - manifestPath: <dir>/manifest.json
//	    command: <dir>/bin/notes
//	    allowPermissions: [savedObjects.internalUser]
//	    config: { archiveInterval: 1m, staleAfter: 720h }
package main

import (
	_ "embed"
	"fmt"
	"os"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

// The manifest Kibana registers (manifestPath) is this same file.
//
//go:embed manifest.json
var manifestJSON []byte

func main() {
	manifest, err := platformsdk.ParseManifest(manifestJSON)
	if err != nil {
		fail(err)
	}
	if err := platformsdk.Run(newPlugin(manifest)); err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "notes:", err)
	os.Exit(1)
}

func newPlugin(manifest *platformsdk.Manifest) *platformsdk.Plugin {
	p := &notesPlugin{}
	return &platformsdk.Plugin{
		Manifest: manifest,
		Setup:    p.setup,
		Start:    p.start,
		Routes: map[string]platformsdk.RouteHandler{
			"create":     p.create,
			"list":       p.list,
			"get":        p.get,
			"update":     p.update,
			"delete":     p.remove,
			"runArchive": p.runArchive,
		},
		Tasks: map[string]platformsdk.TaskRunner{
			archiveTaskType: p.archive,
		},
	}
}
