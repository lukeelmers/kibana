/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LogMeta, Logger } from '@kbn/logging';
import {
  PROTOCOL_VERSION,
  type LogRecord,
  type NegotiationResult,
  type PluginInitRequest,
  type PluginManifest,
  type SdkErrorBody,
  type HostDescriptor,
} from '@kbn/platform-sdk';
import { signToken } from '@kbn/platform-sdk-node';
import type { BackendContext, PluginBackend } from './backends/types';
import type { Placement } from './types';

/** Everything the host knows about 1 SDK plugin. */
export class RegisteredPlugin {
  public backend?: PluginBackend;

  constructor(
    public readonly manifest: PluginManifest,
    public readonly placement: Placement,
    public readonly secret: string,
    public readonly config: unknown,
    public readonly logger: Logger,
    public readonly negotiation: NegotiationResult
  ) {}

  public get id() {
    return this.manifest.id;
  }

  /** Why the plugin cannot run, or undefined when it can. */
  public get problem(): SdkErrorBody | undefined {
    if (this.negotiation.ok) return undefined;
    return {
      code: 'incompatible',
      message: `plugin "${this.id}" is not compatible with this Kibana: ${this.negotiation.reasons.join('; ')}`,
      statusCode: 503,
      details: {
        missingModules: this.negotiation.missingModules,
        unsupportedMajors: this.negotiation.unsupportedMajors,
        ...(this.negotiation.protocolMismatch
          ? { protocolMismatch: this.negotiation.protocolMismatch }
          : {}),
      },
    };
  }

  /** Re-logs a record produced by the plugin under its own logger context. */
  relog(record: LogRecord) {
    const logger = record.logger ? this.logger.get(...record.logger.split('.')) : this.logger;
    const meta =
      record.meta || record.scopeId
        ? ({ platform_sdk: { scope_id: record.scopeId, meta: record.meta } } as unknown as LogMeta)
        : undefined;
    switch (record.level) {
      case 'trace':
        return logger.trace(record.message, meta);
      case 'debug':
        return logger.debug(record.message, meta);
      case 'info':
        return logger.info(record.message, meta);
      case 'warn':
        return logger.warn(record.message, meta);
      case 'error':
        return logger.error(record.message, meta);
      case 'fatal':
        return logger.fatal(record.message, meta);
    }
  }

  backendContext(descriptor: HostDescriptor, hostUrl: () => string): BackendContext {
    const negotiated = this.negotiation.ok ? this.negotiation.modules : {};
    return {
      pluginId: this.id,
      manifest: this.manifest,
      secret: this.secret,
      logger: this.logger,
      relog: (record) => this.relog(record),
      pluginToken: () => signToken({ pluginId: this.id }, this.secret, { ttlSeconds: 60 }),
      buildInitRequest: (): PluginInitRequest => ({
        pluginId: this.id,
        protocol: PROTOCOL_VERSION,
        modules: negotiated,
        config: this.config ?? {},
        host: { ...descriptor, url: hostUrl() },
      }),
    };
  }
}
