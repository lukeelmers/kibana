/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { PluginManifest } from '@kbn/platform-sdk';
// Not `manifest.json`: Node resolves `./manifest` to a .json file before the .ts module.
import manifestJson from './platform_sdk_manifest.json';

/**
 * Platform SDK manifest of the Grok Debugger server side. Kibana registers the routes from this
 * data at setup; the handlers run wherever `platformSdkHost.placement.grokdebugger` says.
 *
 * The single source is `platform_sdk_manifest.json`, the artifact's manifest file: Kibana reads it
 * at setup (`bundled.manifestPath`), the plugin process serves the same data, and the host checks
 * they are the same artifact by hash. The route sets `hostValidation` (http.routes 1.1): Kibana
 * validates the body against `schemas.body` before calling the plugin, in every placement and
 * language. The TypeScript handler keeps `requestBodySchema` for its defaults and types.
 */
export const manifest = manifestJson as PluginManifest;
