/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

// Command grokdebugger runs the Grok Debugger server plugin as a platform SDK plugin process.
//
//	KBN_SDK_SECRET=<32+ chars> KBN_SDK_LISTEN_PORT=4100 grokdebugger [-manifest path] [-print-manifest] [-print-manifest-hash]
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
	"github.com/elastic/kibana/x-pack/platform/plugins/private/grokdebugger/go/grok"
)

func main() {
	manifestPath := flag.String("manifest", "", "serve this manifest instead of the embedded one (for remotes and version tests)")
	printManifest := flag.Bool("print-manifest", false, "print the embedded manifest and exit (the release's manifest file)")
	printHash := flag.Bool("print-manifest-hash", false, "print the manifest identity (sha256 of its canonical JSON) and exit")
	flag.Parse()

	raw := grok.ManifestJSON()
	if *manifestPath != "" {
		var err error
		if raw, err = os.ReadFile(*manifestPath); err != nil {
			fail(err)
		}
	}
	if *printManifest {
		_, _ = os.Stdout.Write(raw)
		return
	}
	if *printHash {
		hash, err := platformsdk.ManifestHash(raw)
		if err != nil {
			fail(err)
		}
		fmt.Println(hash)
		return
	}
	manifest, err := platformsdk.ParseManifest(raw)
	if err != nil {
		fail(err)
	}
	if err := platformsdk.Run(grok.NewPlugin(manifest)); err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintf(os.Stderr, "grokdebugger: %v\n", err)
	os.Exit(1)
}
