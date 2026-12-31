/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { validateManifest } from '@kbn/platform-sdk';
import { toSavedObjectsType } from '@kbn/platform-sdk-host-plugin/server';
import { REMOTE_SOURCES_CLIENT_METHODS } from '../plugin';
import { nightshiftSourcesRouteRepository } from '../routes';
import { nightshiftSourceSavedObjectType } from '../saved_objects/nightshift_source_saved_object';
import { sourceVolumeEventType } from '../lib/telemetry/source_volume_event';
import { SOURCE_VOLUME_TASK_TYPE, TASK_TIMEOUT } from '../lib/telemetry/report_source_volumes';
import { manifest } from './manifest';
import manifestFile from './platform_sdk_manifest.json';
import { repositoryEndpoints } from './route_adapter';
import { SOURCES_CLIENT_METHODS } from './sdk_plugin';

describe('nightshiftSources manifest', () => {
  it('is a valid SDK manifest', () => {
    expect(validateManifest(manifest)).toEqual([]);
  });

  it('is the manifest file Kibana reads at setup (regenerate it when this fails)', () => {
    // node -r ./src/setup_node_env x-pack/solutions/observability/plugins/nightshift_sources/server/sdk/process_entry.ts --print-manifest > x-pack/solutions/observability/plugins/nightshift_sources/server/sdk/platform_sdk_manifest.json
    expect(manifestFile).toEqual(JSON.parse(JSON.stringify(manifest)));
  });

  it('declares exactly the routes of the route repository, with the same security and options', () => {
    const declared = manifest.contributes.routes!;
    const routes = Object.values(nightshiftSourcesRouteRepository);
    expect(declared.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      repositoryEndpoints(nightshiftSourcesRouteRepository)
        .map((e) => `${e.method} ${e.path}`)
        .sort()
    );
    for (const route of routes) {
      const [method, path] = route.endpoint.split(' ');
      const declaration = declared.find(
        (r) => r.method === method.toLowerCase() && r.path === path
      )!;
      expect(declaration.security).toEqual(route.security);
      expect(declaration.access).toEqual((route as any).options.access);
      expect(declaration.options).toEqual({
        summary: (route as any).options.summary,
        description: (route as any).options.description,
      });
    }
  });

  describe('saved object type', () => {
    const declared = toSavedObjectsType(manifest.contributes.savedObjectTypes![0]);
    const original = nightshiftSourceSavedObjectType;

    it('has the same name, visibility, namespace type, mappings and model version changes', () => {
      expect(declared.name).toBe(original.name);
      expect(declared.hidden).toBe(original.hidden);
      expect(declared.namespaceType).toBe(original.namespaceType);
      expect(declared.mappings).toEqual(original.mappings);
      expect(declared.management).toEqual(original.management);
      const changes = (type: typeof original) =>
        Object.fromEntries(
          Object.entries(type.modelVersions as object).map(([v, mv]) => [v, mv.changes])
        );
      expect(changes(declared)).toEqual(changes(original));
    });

    const base = {
      title: 'Checkout',
      tags: ['a'],
      esql: 'FROM logs-*',
      slug: 'checkout',
      view_name: '$.nightshift.sources.default.checkout',
      enabled: true,
      created_by: 'elastic',
      created_at: '2026-12-30T00:00:00.000Z',
      updated_at: '2026-12-30T00:00:00.000Z',
      esql_updated_at: '2026-12-30T00:00:00.000Z',
    };
    const samples: Array<[string, Record<string, unknown>]> = [
      ['valid v1', base],
      ['valid v2', { ...base, type: 'logs', description: 'x' }],
      ['unknown type', { ...base, type: 'profiles' }],
      ['missing title', { ...base, title: undefined }],
      ['too many tags', { ...base, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
      ['long tag', { ...base, tags: ['x'.repeat(65)] }],
      ['long slug', { ...base, slug: 'x'.repeat(65) }],
      ['long view name', { ...base, view_name: 'x'.repeat(343) }],
      ['unknown attribute', { ...base, type: 'logs', extra: 1 }],
      ['enabled as string', { ...base, enabled: 'yes' }],
    ];

    it.each(samples)('accepts or refuses %s like the original schemas', (_name, attributes) => {
      for (const version of ['1', '2', '3'] as const) {
        const outcome = (type: typeof original) => {
          const schemas = (type.modelVersions as any)[version].schemas;
          const run = (schema: any) => {
            try {
              return { ok: schema.validate(attributes) };
            } catch {
              return { error: true };
            }
          };
          return [run(schemas.create), run(schemas.forwardCompatibility)];
        };
        expect(outcome(declared)).toEqual(outcome(original));
      }
    });
  });

  it('declares the volume task and its EBT event type as registered before the port', () => {
    expect(manifest.contributes.tasks).toEqual([
      expect.objectContaining({
        type: SOURCE_VOLUME_TASK_TYPE,
        timeout: TASK_TIMEOUT,
        maxAttempts: 1,
        cost: 'normal',
        priority: 'maintenance',
      }),
    ]);
    expect(manifest.contributes.telemetryEvents).toEqual([
      { eventType: sourceVolumeEventType.eventType, schema: sourceVolumeEventType.schema },
    ]);
  });

  it('declares a contract method for every SourcesClient method the shell forwards', () => {
    expect([...REMOTE_SOURCES_CLIENT_METHODS]).toEqual([...SOURCES_CLIENT_METHODS]);
    const methods = manifest.contributes.contractMethods!.map((m) => m.name);
    for (const name of SOURCES_CLIENT_METHODS) {
      expect(methods).toContain(`sourcesClient.${name}`);
    }
  });
});
