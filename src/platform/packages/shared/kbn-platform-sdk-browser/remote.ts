/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

// What a remote app needs: `defineRemoteApp`, the module types and the error class. No runtime
// dependencies, so a remote bundles only a few hundred bytes of this package.
export * from './src/modules';
export * from './src/remote_app';
export * from './src/errors';
