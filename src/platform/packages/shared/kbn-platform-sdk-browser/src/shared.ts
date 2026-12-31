/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import sharedDependencies from './shared_dependencies.json';

/**
 * The allowlist of packages a remote app must NOT bundle and instead takes from
 * the host page at runtime, because they hold state that has to be a single
 * instance (React, EUI's theme and portals, emotion's style cache).
 *
 * Package name to a map of import specifier to the host global that provides it.
 * Everything else a remote imports is bundled into the remote.
 *
 * The JSON file is the source of truth so non-TypeScript build tooling can
 * read it directly.
 */
export const SHARED_DEPENDENCIES: Readonly<Record<string, Readonly<Record<string, string>>>> =
  sharedDependencies;
