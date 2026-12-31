/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

// Everything, for the host. Remotes import `@kbn/platform-sdk-browser/remote`, which has no
// runtime dependencies.
export * from './remote';
export * from './src/manifest';
export * from './src/negotiate';
export * from './src/versions';
export { SHARED_DEPENDENCIES } from './src/shared';
