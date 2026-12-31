/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React from 'react';
// Imported into this plugin's bundle from the same node_modules the shared-deps bundle is built
// from, in the same build. React reports its own version at runtime.
import { version as euiVersion } from '@elastic/eui/package.json';
import { version as emotionReactVersion } from '@emotion/react/package.json';

/**
 * Exact version of each shared singleton package the page provides, derived in the browser from
 * what the page actually loads. Nothing is read from package.json at runtime on the server (a
 * built distributable has no `dependencies` there). Keys must match the SDK's shared dependency
 * allowlist; `shared_versions.test.ts` checks that and the versions.
 */
export const getSharedVersions = (): Record<string, string> => ({
  react: React.version,
  '@elastic/eui': euiVersion,
  '@emotion/react': emotionReactVersion,
});
