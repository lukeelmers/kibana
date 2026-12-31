/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Boom from '@hapi/boom';
import { SavedObjectsErrorHelpers, type CoreStart, type KibanaRequest } from '@kbn/core/server';
import {
  PlatformSdkError,
  SAVED_OBJECTS_ERROR_CODES,
  type SavedObjectsErrorCode,
} from '@kbn/platform-sdk';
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
 * `background` method runs with no user. Every failure is a Boom error, so consumers handle 1 kind:
 * - an error the method threw with an HTTP status has that status and message, as if the method
 *   had run in Kibana; a saved objects client error is core's decorated error of the same kind, so
 *   `SavedObjectsErrorHelpers.isNotFoundError` and the like work across the boundary;
 * - an SDK failure (plugin unavailable, incompatible, timeout...) has the code's status (503, 504...)
 *   and `data: { code, details }`.
 * Like a call on an in-process contract, it does not abort when the consumer's request does.
 */
export async function invokeContract(
  plugin: RegisteredPlugin,
  method: string,
  args: unknown[],
  options: { request?: KibanaRequest },
  deps: ContractClientDeps
): Promise<unknown> {
  try {
    return await invoke(plugin, method, args, options, deps);
  } catch (error) {
    throw toBoom(error);
  }
}

/** The Boom error a consumer gets for a contract failure. */
export function toBoom(error: unknown): Boom.Boom {
  if (Boom.isBoom(error)) return error;
  if (error instanceof PlatformSdkError) {
    const status = error.details?.status;
    if (typeof status === 'number' && status >= 400 && status <= 599) {
      return (
        savedObjectsError(error.message, status, error.details) ??
        new Boom.Boom(error.message, { statusCode: status })
      );
    }
    return new Boom.Boom(error.message, {
      statusCode: error.statusCode,
      data: { code: error.code, ...(error.details ? { details: error.details } : {}) },
    });
  }
  return Boom.boomify(error instanceof Error ? error : new Error(String(error)));
}

/** Core's decorated saved objects error for a contract failure carrying a saved objects code. */
function savedObjectsError(
  message: string,
  status: number,
  details: Record<string, unknown> | undefined
): Boom.Boom | undefined {
  const code = details?.code;
  if (!SAVED_OBJECTS_ERROR_CODES.includes(code as SavedObjectsErrorCode)) return undefined;
  const object = details?.object as { type?: string; id?: string } | undefined;
  const error = new Error(message);
  switch (code as SavedObjectsErrorCode) {
    case 'notFound':
      return SavedObjectsErrorHelpers.createGenericNotFoundError(
        object?.type ?? null,
        object?.id ?? null
      );
    case 'conflict':
      return SavedObjectsErrorHelpers.decorateConflictError(error);
    case 'forbidden':
      return status === 401
        ? SavedObjectsErrorHelpers.decorateNotAuthorizedError(error)
        : SavedObjectsErrorHelpers.decorateForbiddenError(error);
    case 'badRequest':
      return SavedObjectsErrorHelpers.decorateBadRequestError(error);
    case 'unsupportedType':
      return object?.type
        ? SavedObjectsErrorHelpers.createUnsupportedTypeError(object.type)
        : SavedObjectsErrorHelpers.decorateBadRequestError(error);
    case 'tooManyRequests':
      return SavedObjectsErrorHelpers.decorateTooManyRequestsError(error);
    case 'entityTooLarge':
      return SavedObjectsErrorHelpers.decorateRequestEntityTooLargeError(error);
    case 'unavailable':
      return SavedObjectsErrorHelpers.decorateEsUnavailableError(error);
    case 'general':
      return SavedObjectsErrorHelpers.decorateGeneralError(error);
  }
}

async function invoke(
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
    throw new PlatformSdkError(plugin.problem.code, plugin.problem.message, {
      ...(plugin.problem.details ? { details: plugin.problem.details } : {}),
    });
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
  } finally {
    callback.close();
  }
}
