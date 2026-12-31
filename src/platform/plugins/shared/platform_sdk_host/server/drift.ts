/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CoreStart } from '@kbn/core/server';
import { mappingFieldTypes, type SavedObjectTypeDeclaration } from '@kbn/platform-sdk';

export interface DriftResult {
  /** Refuse the plugin: its mappings changed without a new model version. */
  problems: string[];
  /** Worth logging, no action (e.g. an older node during a rolling upgrade). */
  warnings: string[];
}

/** `10.<modelVersion>.0` (core's virtual version) to the model version, or undefined. */
function modelVersionOf(virtualVersion: unknown) {
  const match = typeof virtualVersion === 'string' ? /^10\.(\d+)\.0$/.exec(virtualVersion) : null;
  return match ? Number(match[1]) : undefined;
}

function latestModelVersion(type: SavedObjectTypeDeclaration) {
  return Math.max(0, ...Object.keys(type.modelVersions ?? {}).map(Number));
}

/**
 * Compares the saved object types a manifest declares with what the cluster stores, after core ran
 * its migrations. It is the runtime stand-in for the CI checks in-repo types go through
 * (`check_saved_objects`), for manifests that ship outside Kibana's repository:
 * - The index is at the declared model version: the declared mapped fields must all be mapped,
 *   with the same types. A field declared without a new model version is not added by core's
 *   migration, so it would be silently unmapped (and a retyped field would be wrong): refused.
 * - The index is at a newer model version: a newer release of the plugin migrated it (a rollback,
 *   or a node starting with an older manifest than the cluster). Refused: this release would drop
 *   the newer attributes on every partial update (core's forward compatibility schema strips
 *   unknown attributes). Nodes already running keep running; core's own rollback support is
 *   deliberately not used for SDK types.
 * - The index is at an older model version, or has no entry: core's migration did not apply this
 *   type (warned; nothing to compare yet).
 * Fields mapped in the index but no longer declared are warned: removing a mapping needs a model
 * version, and stays in the index anyway.
 */
export async function checkSavedObjectDrift(
  types: readonly SavedObjectTypeDeclaration[],
  coreStart: Pick<CoreStart, 'savedObjects' | 'elasticsearch'>
): Promise<DriftResult> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const client = coreStart.elasticsearch.client.asInternalUser;
  const mappingsByIndex = new Map<string, any>();
  for (const type of types) {
    const index = coreStart.savedObjects.getIndexForType(type.name);
    if (!mappingsByIndex.has(index)) {
      const response = await client.indices.getMapping({ index });
      // The index name is an alias: take the concrete index behind it.
      mappingsByIndex.set(index, Object.values(response)[0]?.mappings ?? {});
    }
    const mappings = mappingsByIndex.get(index);
    const stored = modelVersionOf(mappings?._meta?.mappingVersions?.[type.name]);
    const declared = latestModelVersion(type);
    if (stored === undefined || stored < declared) {
      warnings.push(
        `saved object type "${type.name}": ${index} is at model version ${stored ?? 'none'}, ` +
          `the manifest declares ${declared}; mappings not compared`
      );
      continue;
    }
    if (stored > declared) {
      problems.push(
        `saved object type "${type.name}": ${index} is at model version ${stored}, migrated by a ` +
          `newer release of the plugin; this manifest declares ${declared}. Rolling a plugin back ` +
          `across a model version is not supported (this release would drop the newer attributes ` +
          `on partial updates): deploy a release that declares model version ${stored} or later`
      );
      continue;
    }
    const want = mappingFieldTypes(type.mappings?.properties ?? {});
    const have = mappingFieldTypes(mappings?.properties?.[type.name]?.properties ?? {});
    const missing = [...want].filter(([path]) => !have.has(path)).map(([path]) => path);
    const retyped = [...want]
      .filter(([path, fieldType]) => have.has(path) && have.get(path) !== fieldType)
      .map(
        ([path, fieldType]) => `${path} (${have.get(path)} in the index, ${fieldType} declared)`
      );
    const removed = [...have.keys()].filter((path) => !want.has(path));
    if (missing.length > 0 || retyped.length > 0) {
      problems.push(
        `saved object type "${type.name}" changed its mappings without a new model version ` +
          `(model version ${declared}): ` +
          [
            missing.length > 0 ? `not mapped in ${index}: ${missing.join(', ')}` : '',
            retyped.length > 0 ? `retyped: ${retyped.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('; ') +
          '. Add a model version with a mappings_addition change.'
      );
    }
    if (removed.length > 0) {
      warnings.push(
        `saved object type "${type.name}": mapped in ${index} but no longer declared: ${removed.join(', ')}`
      );
    }
  }
  return { problems, warnings };
}
