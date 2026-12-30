/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Path from 'path';

export { runPlugin, type RunPluginOptions, type RunningPlugin } from './src/run_plugin';
export { PluginRuntime, type PluginRuntimeOptions } from './src/runtime';
export { HttpHostTransport, type HostCallOptions, type HostTransport } from './src/host_transport';
export { ProxyElasticsearchClient } from './src/elasticsearch_client';
export {
  createJsonLogger,
  stdoutLogSink,
  type CreateLoggerOptions,
  type JsonLogger,
  type LogSink,
} from './src/logger';
export {
  bearerToken,
  decodeTokenUnverified,
  generateSecret,
  nowInSeconds,
  signToken,
  verifyToken,
  type VerifyOptions,
} from './src/token';

/** Absolute path of the bootstrap script a host spawns with `process.execPath <bootstrap> <entry>`. */
export const PROCESS_BOOTSTRAP_PATH = Path.resolve(__dirname, 'bootstrap', 'run_entry.js');
