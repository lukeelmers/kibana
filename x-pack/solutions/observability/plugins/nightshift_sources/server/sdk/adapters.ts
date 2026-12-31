/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type {
  AnalyticsServiceStart,
  ElasticsearchClient,
  ISavedObjectsRepository,
  ISavedObjectsSerializer,
  Logger,
  SavedObjectsClientContract,
} from '@kbn/core/server';
import { SavedObjectsErrorHelpers } from '@kbn/core-saved-objects-server';
import { PROJECT_ROUTING_ALL } from '@kbn/cps-server-utils';
import { savedObjectRawId, type Logger as SdkLogger } from '@kbn/platform-sdk';
import {
  SavedObjectsClientError,
  type Scope,
  type SdkSavedObjectsClient,
} from '@kbn/platform-sdk-node';
import { EsqlViewsClient } from '../lib/esql_views_client';
import { SourcesClient } from '../lib/sources_client';

/**
 * The seams between the platform SDK and the plugin's unchanged domain code: they give
 * `SourcesClient`, `EsqlViewsClient` and `reportSourceVolumes` the core-shaped dependencies they
 * were written against, built from 1 scope.
 */

type LogMessage = string | Error | (() => string);

/** Core's `Logger` on top of the SDK logger (function messages, `get`, `isLevelEnabled`). */
export function toCoreLogger(logger: SdkLogger): Logger {
  const text = (message: LogMessage) => (typeof message === 'function' ? message() : message);
  const coreLogger = {
    trace: (message: LogMessage, meta?: any) => logger.trace(String(text(message)), meta),
    debug: (message: LogMessage, meta?: any) => logger.debug(String(text(message)), meta),
    info: (message: LogMessage, meta?: any) => logger.info(String(text(message)), meta),
    warn: (message: LogMessage, meta?: any) => logger.warn(text(message), meta),
    error: (message: LogMessage, meta?: any) => logger.error(text(message), meta),
    fatal: (message: LogMessage, meta?: any) => logger.fatal(text(message), meta),
    log: () => {},
    isLevelEnabled: () => true,
    get: (...parts: string[]) => toCoreLogger(logger.get(...parts)),
  };
  return coreLogger as unknown as Logger;
}

/**
 * Turns a saved objects outcome of the SDK back into the error core's client throws, so
 * `SavedObjectsErrorHelpers.isNotFoundError` and Boom status checks keep working.
 */
export function toCoreSavedObjectsError(error: unknown): unknown {
  if (!(error instanceof SavedObjectsClientError)) return error;
  const cause = new Error(error.message);
  switch (error.code) {
    case 'notFound':
      return error.object?.id
        ? SavedObjectsErrorHelpers.createGenericNotFoundError(error.object.type, error.object.id)
        : SavedObjectsErrorHelpers.createGenericNotFoundError();
    case 'conflict':
      return SavedObjectsErrorHelpers.decorateConflictError(cause);
    case 'forbidden':
      return error.statusCode === 401
        ? SavedObjectsErrorHelpers.decorateNotAuthorizedError(cause)
        : SavedObjectsErrorHelpers.decorateForbiddenError(cause);
    case 'badRequest':
    case 'unsupportedType':
      return SavedObjectsErrorHelpers.decorateBadRequestError(cause);
    case 'entityTooLarge':
      return SavedObjectsErrorHelpers.decorateRequestEntityTooLargeError(cause);
    case 'tooManyRequests':
      return SavedObjectsErrorHelpers.decorateTooManyRequestsError(cause);
    case 'unavailable':
      return SavedObjectsErrorHelpers.decorateEsUnavailableError(cause);
    default:
      return SavedObjectsErrorHelpers.decorateGeneralError(cause);
  }
}

/** The SDK saved objects client with core's error shapes. Positional arguments already match. */
export function toCoreSavedObjectsClient<
  T extends SavedObjectsClientContract | ISavedObjectsRepository,
>(client: SdkSavedObjectsClient): T {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      if (property === 'createPointInTimeFinder') {
        return (...args: unknown[]) => {
          const finder = value.apply(target, args);
          return {
            async *find() {
              try {
                yield* finder.find();
              } catch (error) {
                throw toCoreSavedObjectsError(error);
              }
            },
            close: () => finder.close(),
          };
        };
      }
      return async (...args: unknown[]) => {
        try {
          return await value.apply(target, args);
        } catch (error) {
          throw toCoreSavedObjectsError(error);
        }
      };
    },
  }) as unknown as T;
}

/** The only serializer method `SourcesClient` uses, for its single-namespace type. */
export const serializer = {
  generateRawId: (namespace: string | undefined, type: string, id: string) =>
    savedObjectRawId('single', namespace, type, id),
} as unknown as ISavedObjectsSerializer;

/**
 * The SDK's `elasticsearch` clients have the typed API of core's `ElasticsearchClient` (both are
 * the official client without connection management).
 */
const es = (client: unknown) => client as ElasticsearchClient;

/** Cross-project routing to every linked project, as core's `PROJECT_ROUTING_ALL`. */
export const allProjects = { mode: 'expression' as const, value: PROJECT_ROUTING_ALL };

/**
 * Builds the `SourcesClient` the routes and the contract use, for 1 request scope. Same wiring as
 * `createSourcesClient` in the Kibana plugin: views live in the origin project, while validation
 * and health probes read the data behind a source, which under CPS may live in linked projects, so
 * `dataEsClient` routes across all of them (elasticsearch 1.2 `projectRouting`). `onChange` reaches
 * the shell's emitter through `contract.emit`.
 */
export function createScopedSourcesClient(scope: Scope): SourcesClient {
  const logger = toCoreLogger(scope.logger);
  return new SourcesClient({
    soClient: toCoreSavedObjectsClient<SavedObjectsClientContract>(
      scope.savedObjects.asCurrentUser
    ),
    serializer,
    viewsClient: new EsqlViewsClient({
      userEsClient: es(scope.elasticsearch.asCurrentUser),
      internalEsClient: es(scope.elasticsearch.asInternalUser),
    }),
    dataEsClient: es(
      scope.elasticsearch.withOptions({ projectRouting: allProjects }).asCurrentUser
    ),
    internalEsClient: es(scope.elasticsearch.asInternalUser),
    logger: logger.get('sources'),
    username: scope.principal?.username ?? '<system>',
    spaceId: scope.space ?? 'default',
    onChange: (change) => scope.contract.emit('sourceChanged', change),
  });
}

/**
 * Core's analytics `reportEvent` is synchronous and fire and forget; the SDK call is a host call
 * that must finish while the scope is open. This keeps the synchronous signature for the unchanged
 * caller and lets the task wait for the reports before it returns.
 */
export function createTrackingAnalytics(scope: Scope) {
  const pending: Array<Promise<void>> = [];
  const analytics = {
    reportEvent: (eventType: string, data: Record<string, unknown>) => {
      pending.push(scope.telemetry.reportEvent(eventType, data));
    },
  } as unknown as AnalyticsServiceStart;
  return { analytics, flush: () => Promise.all(pending) };
}

/** The repository the volume task reads every space's sources with (`savedObjects.internalUser`). */
export const internalSourcesRepository = (scope: Scope) =>
  toCoreSavedObjectsClient<ISavedObjectsRepository>(scope.savedObjects.asInternalUser);
