/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginManifest } from './manifest';
import type { SavedObjectTypeDeclaration } from './modules/saved_objects';

/**
 * Saved object compatibility between 2 releases of a plugin's manifest: the checks Kibana's own CI
 * runs on in-repo types (`check_saved_objects`), for a manifest shipped outside the repository.
 * A plugin author runs it in their CI against the manifest of their last release
 * (`node scripts/check_manifest_compat.js <previous.json> <next.json>`). Rules:
 * - a released type is never removed (its documents would block the next reindexing upgrade);
 * - a released model version never changes;
 * - mappings change only with a new model version, and every added field is in a
 *   `mappings_addition` of a new version; fields are never removed or retyped;
 * - model versions only grow.
 * Returns 1 line per problem, empty when compatible.
 */
export function checkManifestCompatibility(previous: PluginManifest, next: PluginManifest) {
  const problems: string[] = [];
  const nextTypes = new Map(
    (next.contributes.savedObjectTypes ?? []).map((type) => [type.name, type])
  );
  for (const before of previous.contributes.savedObjectTypes ?? []) {
    const after = nextTypes.get(before.name);
    if (!after) {
      problems.push(
        `saved object type "${before.name}" was removed; its documents would stay in Kibana's index`
      );
      continue;
    }
    problems.push(...compareType(before, after));
  }
  return problems;
}

function compareType(before: SavedObjectTypeDeclaration, after: SavedObjectTypeDeclaration) {
  const problems: string[] = [];
  const name = before.name;
  const beforeVersions = Object.keys(before.modelVersions ?? {}).map(Number);
  const afterVersions = Object.keys(after.modelVersions ?? {}).map(Number);
  const beforeLatest = Math.max(0, ...beforeVersions);
  const afterLatest = Math.max(0, ...afterVersions);
  if (afterLatest < beforeLatest) {
    problems.push(`"${name}": model version ${beforeLatest} was removed`);
  }
  for (const version of beforeVersions) {
    const was = before.modelVersions![String(version)];
    const is = after.modelVersions?.[String(version)];
    if (stableJson(was) !== stableJson(is)) {
      problems.push(`"${name}": released model version ${version} changed`);
    }
  }
  if (before.namespaceType !== after.namespaceType) {
    problems.push(`"${name}": namespaceType changed`);
  }

  const beforeFields = mappingFieldTypes(before.mappings.properties);
  const afterFields = mappingFieldTypes(after.mappings.properties);
  const added = new Set<string>();
  for (let version = beforeLatest + 1; version <= afterLatest; version++) {
    for (const change of after.modelVersions?.[String(version)]?.changes ?? []) {
      if (change.type === 'mappings_addition') {
        for (const path of mappingFieldTypes(change.addedMappings).keys()) added.add(path);
      }
    }
  }
  for (const [path, type] of beforeFields) {
    if (!afterFields.has(path)) {
      problems.push(`"${name}": mapping "${path}" was removed`);
    } else if (afterFields.get(path) !== type) {
      problems.push(
        `"${name}": mapping "${path}" changed type from ${type} to ${afterFields.get(path)}`
      );
    }
  }
  for (const path of afterFields.keys()) {
    if (!beforeFields.has(path) && !added.has(path)) {
      problems.push(
        `"${name}": mapping "${path}" was added without a mappings_addition in a new model version`
      );
    }
  }
  return problems;
}

/**
 * Dotted path of every mapped field (objects, leaves and multi-fields) to its type. Also used by
 * the host to compare declared mappings with the mappings stored in Elasticsearch.
 */
export function mappingFieldTypes(properties: unknown, at = ''): Map<string, string> {
  const fields = new Map<string, string>();
  if (typeof properties !== 'object' || properties === null) return fields;
  for (const [name, raw] of Object.entries(properties as Record<string, unknown>)) {
    const field = (raw ?? {}) as Record<string, unknown>;
    const path = at ? `${at}.${name}` : name;
    const type = typeof field.type === 'string' ? field.type : 'object';
    fields.set(path, type);
    if (field.properties !== undefined) {
      for (const [sub, subType] of mappingFieldTypes(field.properties, path)) {
        fields.set(sub, subType);
      }
    }
    if (typeof field.fields === 'object' && field.fields !== null) {
      for (const [sub, subField] of Object.entries(field.fields as Record<string, unknown>)) {
        const subType = (subField as Record<string, unknown>)?.type;
        fields.set(`${path}.${sub}`, typeof subType === 'string' ? subType : 'object');
      }
    }
  }
  return fields;
}

/** JSON with sorted keys. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
