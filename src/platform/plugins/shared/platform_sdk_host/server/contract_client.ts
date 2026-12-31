/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Boom from '@hapi/boom';
import type { CoreStart, KibanaRequest } from '@kbn/core/server';
import { PlatformSdkError } from '@kbn/platform-sdk';
import type { CallbackFactory } from './callbacks';
import type { RegisteredPlugin } from './registered_plugin';

export interface ContractClientDeps {
  callbacks: CallbackFactory;
  getCoreStart(): Promise<CoreStart>;
  readyTimeoutMs: number;
}

/**
 * Calls a contract method of the plugin for its Kibana shell (`contract_v1_invoke`). A method
 * declared `scope: request` needs the consumer's KibanaRequest and runs as that request's user; a
 * `background` method runs with no user. An error the method threw with an HTTP status comes back
 * as a Boom error with that status and message, as if the method had run in Kibana. Like a call
 * on an in-process contract, it does not abort when the consumer's request does.
 */
export async function invokeContract(
  plugin: RegisteredPlugin,
  method: string,
  args: unknown[],
  options: { request?: KibanaRequest },
  deps: ContractClientDeps
): Promise<unknown> {
  const declaration = (plugin.manifest.contributes.contractMethods ?? []).find(
    (m) => m.name === method
  );
  if (!declaration) {
    throw new PlatformSdkError(
      'not_found',
      `plugin "${plugin.id}" does not declare the contract method "${method}"`
    );
  }
  if (declaration.scope === 'request' && !options.request) {
    throw new PlatformSdkError(
      'bad_request',
      `contract method "${method}" of "${plugin.id}" needs a KibanaRequest`
    );
  }
  if (plugin.problem) {
    throw new PlatformSdkError(plugin.problem.code, plugin.problem.message);
  }
  const backend = plugin.backend;
  if (!backend) {
    throw new PlatformSdkError('unavailable', `plugin "${plugin.id}" is not started`);
  }
  await backend.whenReady(deps.readyTimeoutMs);

  const callback =
    declaration.scope === 'request'
      ? await deps.callbacks.openForRequest(plugin, options.request!, await deps.getCoreStart())
      : await deps.callbacks.openBackground(plugin);
  try {
    const response = await backend.call(
      'contract_v1_invoke',
      { ...callback.envelope, method, args: JSON.parse(JSON.stringify(args ?? [])) },
      { timeoutMs: callback.timeoutMs }
    );
    return response.result;
  } catch (error) {
    const status = error instanceof PlatformSdkError ? error.details?.status : undefined;
    if (typeof status === 'number' && status >= 400 && status <= 599) {
      throw new Boom.Boom(error.message, { statusCode: status });
    }
    throw error;
  } finally {
    callback.close();
  }
}
