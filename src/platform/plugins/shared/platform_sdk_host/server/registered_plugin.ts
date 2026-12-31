/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BehaviorSubject } from 'rxjs';
import { ServiceStatusLevels, type KibanaRequest, type ServiceStatus } from '@kbn/core/server';
import type { LogMeta, Logger } from '@kbn/logging';
import {
  LOG_LEVELS,
  PROTOCOL_VERSION,
  type HostDescriptor,
  type LogLevel,
  type LogRecord,
  type NegotiationResult,
  type PluginInitRequest,
  type PluginManifest,
  type SdkErrorBody,
} from '@kbn/platform-sdk';
import type { PluginBackend, ReadinessChange } from './backends/types';
import type { ContractShell, Placement } from './types';

/** Longest log message kept from a plugin; the rest is cut. */
const MAX_LOG_MESSAGE_LENGTH = 8 * 1024;

const LOGGER_SEGMENT = /^[a-zA-Z0-9_-]+$/;

/**
 * What an operator sees for a plugin (introspection route, status):
 * - `refused`: Kibana refused the manifest at start (validation, collision, negotiation, shell
 *   mismatch, saved object drift). Only a restart with another manifest changes it.
 * - `incompatible`: the process was refused at connect (another manifest, id or protocol); Kibana
 *   keeps trying, so deploying the matching process recovers.
 * - `starting`, `ready`, `reconnecting`, `failed` (gave up: listener, restarts), `stopped`.
 */
export type PluginState =
  | 'registered'
  | 'refused'
  | 'starting'
  | 'ready'
  | 'reconnecting'
  | 'incompatible'
  | 'failed'
  | 'stopped';

export interface PluginStateInfo {
  state: PluginState;
  /** ISO time of the last state change. */
  since: string;
  message: string;
  lastError?: { code: string; message: string; at: string; details?: Record<string, unknown> };
}

/** Everything the host knows about 1 SDK plugin. */
export class RegisteredPlugin {
  public backend?: PluginBackend;
  /** What the plugin's Kibana shell handles (contract events). */
  public contractShell?: ContractShell;
  /**
   * Why the host refused the manifest (admission, a failed registration, saved object mapping
   * drift). The plugin does not run; its routes answer `503 incompatible`.
   */
  public manifestProblems: string[] = [];
  /** Whether Kibana reads the plugin's stdout (sent in init as `stdoutCaptured`). */
  public stdoutCaptured = false;
  /** Where Kibana loaded the manifest from (a file path, or `registerPlugin`). */
  public manifestSource = 'registerPlugin';
  /** `sha256:<hex>` of the manifest's RFC 8785 (JCS) canonical JSON. */
  public manifestHash = '';
  private stateInfo: PluginStateInfo = {
    state: 'registered',
    since: new Date().toISOString(),
    message: 'registered, not started',
  };
  public readonly status$ = new BehaviorSubject<ServiceStatus>({
    level: ServiceStatusLevels.degraded,
    summary: 'registered, not started',
  });

  constructor(
    public readonly manifest: PluginManifest,
    public readonly placement: Placement,
    public readonly secret: string,
    public readonly config: unknown,
    public readonly logger: Logger,
    public readonly negotiation: NegotiationResult,
    /** Manifest permissions that are in effect (for remotes, only those the operator allowed). */
    public readonly permissions: readonly string[]
  ) {}

  public get id() {
    return this.manifest.id;
  }

  /** The current state, for the introspection route. */
  public get state(): PluginStateInfo {
    return this.stateInfo;
  }

  /** Versions negotiated per module, or undefined when negotiation failed. */
  negotiatedVersion(module: string): string | undefined {
    return this.negotiation.ok && Object.hasOwn(this.negotiation.modules, module)
      ? this.negotiation.modules[module]
      : undefined;
  }

  /** Records a state change and publishes it as a service status. */
  setState(state: PluginState, message: string, error?: SdkErrorBody) {
    const now = new Date().toISOString();
    this.stateInfo = {
      state,
      since: now,
      message,
      ...(error
        ? {
            lastError: {
              code: error.code,
              message: error.message,
              at: now,
              ...(error.details ? { details: error.details } : {}),
            },
          }
        : this.stateInfo.lastError
          ? { lastError: this.stateInfo.lastError }
          : {}),
    };
    const level =
      state === 'ready'
        ? ServiceStatusLevels.available
        : state === 'stopped'
          ? ServiceStatusLevels.unavailable
          : ServiceStatusLevels.degraded;
    this.status$.next({
      level,
      summary: `SDK plugin "${this.id}" is ${state}${message && state !== 'ready' ? `: ${message}` : ''}`,
      meta: {
        pluginId: this.id,
        version: this.manifest.version,
        state,
        manifestHash: this.manifestHash,
      },
    });
  }

  /** Applies a backend readiness change (wired as `BackendContext.onStateChange`). */
  onReadinessChange(change: ReadinessChange) {
    if (change.state === 'failed' && change.error?.code === 'incompatible') {
      this.setState('incompatible', change.reason, change.error.toEnvelope().error);
      return;
    }
    const state: PluginState =
      change.detail === 'reconnecting' ? 'reconnecting' : (change.state as PluginState);
    // A new error replaces the last one: a crash after a refusal is reported as the crash.
    const error = change.error
      ? change.error.toEnvelope().error
      : change.state === 'failed'
        ? { code: 'unavailable' as const, message: change.reason }
        : undefined;
    this.setState(state, change.reason, error);
  }

  hasPermission(permission: string) {
    return this.permissions.includes(permission);
  }

  /** Delivers a contract event to the shell's handler and waits for it. No handler: nothing happens. */
  async emitContractEvent(event: string, data: unknown, request?: KibanaRequest) {
    await this.contractShell?.onEvent?.(event, data, request ? { request } : {});
  }

  /** Logs a security-relevant action of the plugin. */
  audit(message: string) {
    this.logger.get('audit').info(message);
  }

  /** Why the plugin cannot run, or undefined when it can. */
  public get problem(): SdkErrorBody | undefined {
    if (this.manifestProblems.length > 0) {
      return {
        code: 'incompatible',
        // The problems themselves are in Kibana's log (operator-facing), not in responses.
        message: `plugin "${this.id}" is disabled because Kibana refused its manifest`,
        statusCode: 503,
        details: { reason: 'invalid_manifest' },
      };
    }
    if (this.negotiation.ok) return undefined;
    return {
      code: 'incompatible',
      message: `plugin "${this.id}" is not compatible with this Kibana: ${this.negotiation.reasons.join('; ')}`,
      statusCode: 503,
      details: {
        reason: 'incompatible',
        missingModules: this.negotiation.missingModules,
        unsupportedVersions: this.negotiation.unsupportedVersions,
        ...(this.negotiation.protocolMismatch
          ? { protocolMismatch: this.negotiation.protocolMismatch }
          : {}),
      },
    };
  }

  /**
   * Re-logs a record produced by the plugin under its own logger. The record comes from another
   * process, so it is checked: unknown levels are dropped, control characters are removed (no
   * forged log lines), long messages are cut, and the context only takes well-formed segments.
   */
  relog(record: unknown, scopeId?: string) {
    if (!isLogRecord(record)) return false;
    const segments = (record.logger ?? '').split('.').filter((part) => LOGGER_SEGMENT.test(part));
    const logger = segments.length > 0 ? this.logger.get(...segments) : this.logger;
    // `scope_id` is the scope the host saw the record in (logging_v1_write), never the plugin's
    // claim. A record queued in another scope keeps its own id as `reported_scope_id`. Records
    // from stdout have no verified scope.
    const reported = record.scopeId !== undefined && record.scopeId !== scopeId;
    const timestamp =
      typeof record['@timestamp'] === 'string' && !Number.isNaN(Date.parse(record['@timestamp']))
        ? record['@timestamp']
        : undefined;
    const meta = {
      platform_sdk: {
        ...(scopeId !== undefined ? { scope_id: scopeId } : {}),
        ...(reported ? { reported_scope_id: record.scopeId } : {}),
        // Kibana stamps the line when it relogs it; the plugin's own time is kept here.
        ...(timestamp ? { timestamp } : {}),
        ...(record.meta ? { meta: record.meta } : {}),
      },
    } as unknown as LogMeta;
    logger[record.level](sanitizeLogText(record.message), meta);
    return true;
  }

  /** The level Kibana logs this plugin at, sent in init so the plugin does not build what is dropped. */
  logLevel(): LogLevel {
    const enabled = LOG_LEVELS.find((level) => this.logger.isLevelEnabled(level));
    return enabled ?? 'fatal';
  }

  buildInitRequest(descriptor: HostDescriptor): PluginInitRequest {
    return {
      pluginId: this.id,
      protocol: PROTOCOL_VERSION,
      modules: this.negotiation.ok ? this.negotiation.modules : {},
      config: this.config ?? {},
      host: descriptor,
      logLevel: this.logLevel(),
      stdoutCaptured: this.stdoutCaptured,
    };
  }
}

/** Removes control characters (including newlines) and cuts the text to a sane length. */
export function sanitizeLogText(text: string) {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  return clean.length > MAX_LOG_MESSAGE_LENGTH
    ? `${clean.slice(0, MAX_LOG_MESSAGE_LENGTH)}... [truncated]`
    : clean;
}

function isLogRecord(value: unknown): value is LogRecord {
  const record = value as LogRecord;
  return (
    typeof record === 'object' &&
    record !== null &&
    typeof record.message === 'string' &&
    LOG_LEVELS.includes(record.level) &&
    (record.logger === undefined || typeof record.logger === 'string') &&
    (record.scopeId === undefined || typeof record.scopeId === 'string') &&
    (record.meta === undefined || (typeof record.meta === 'object' && record.meta !== null))
  );
}
