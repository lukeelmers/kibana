/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import validSemver from 'semver/functions/valid';
import validRange from 'semver/ranges/valid';

export const APP_CATEGORIES = [
  'kibana',
  'enterpriseSearch',
  'observability',
  'security',
  'management',
] as const;

export const APP_VISIBLE_IN = [
  'globalSearch',
  'classicSideNav',
  'projectSideNav',
  'home',
  'kibanaOverview',
] as const;

/** The `manifest.json` a remote app build emits next to its bundle. */
export interface RemoteAppManifest {
  /** Unique id of the remote. The bundle must call `defineRemoteApp` with this id. */
  id: string;
  /** Version of the remote (semver). Used to key immutable caching of its files. */
  version: string;
  title: string;
  sdk: {
    /** SDK module name to the integer major version the remote was written against. */
    requires: Record<string, number>;
  };
  /** Shared singleton package name to the semver range the remote was built against. */
  shared: Record<string, string>;
  /** Data used to register the Kibana application before any remote code is loaded. */
  app: {
    id: string;
    title: string;
    euiIconType?: string;
    category?: (typeof APP_CATEGORIES)[number];
    order?: number;
    visibleIn?: Array<(typeof APP_VISIBLE_IN)[number]>;
  };
  bundle: {
    /** Path of the entry script, relative to the manifest. */
    entry: string;
  };
}

export type ManifestValidationResult =
  | { valid: true; manifest: RemoteAppManifest }
  | { valid: false; errors: string[] };

const ID_PATTERN = '^[a-zA-Z][a-zA-Z0-9_-]*$';
const idRegExp = new RegExp(ID_PATTERN);

/**
 * JSON schema (draft 2020-12) for `manifest.json`. Kept next to
 * {@link validateManifest} so tooling in any language can check a manifest the
 * same way the host does. Additional properties are allowed so newer remotes
 * can add fields without breaking older hosts.
 */
export const remoteAppManifestJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Kibana remote app manifest',
  type: 'object',
  required: ['id', 'version', 'title', 'sdk', 'shared', 'app', 'bundle'],
  properties: {
    id: { type: 'string', pattern: ID_PATTERN },
    version: { type: 'string', description: 'semver version' },
    title: { type: 'string', minLength: 1 },
    sdk: {
      type: 'object',
      required: ['requires'],
      properties: {
        requires: {
          type: 'object',
          additionalProperties: { type: 'integer', minimum: 1 },
        },
      },
    },
    shared: {
      type: 'object',
      additionalProperties: { type: 'string', description: 'semver range' },
    },
    app: {
      type: 'object',
      required: ['id', 'title'],
      properties: {
        id: { type: 'string', pattern: ID_PATTERN },
        title: { type: 'string', minLength: 1 },
        euiIconType: { type: 'string' },
        category: { enum: [...APP_CATEGORIES] },
        order: { type: 'number' },
        visibleIn: { type: 'array', items: { enum: [...APP_VISIBLE_IN] } },
      },
    },
    bundle: {
      type: 'object',
      required: ['entry'],
      properties: {
        entry: { type: 'string', pattern: '^(?!/)(?!.*\\.\\.).+\\.js$' },
      },
    },
  },
} as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** Validates parsed `manifest.json` content. Mirrors {@link remoteAppManifestJsonSchema}. */
export function validateManifest(input: unknown): ManifestValidationResult {
  const errors: string[] = [];

  if (!isObject(input)) {
    return { valid: false, errors: ['manifest must be a JSON object'] };
  }
  const { id, version, title, sdk, shared, app, bundle } = input;

  if (typeof id !== 'string' || !idRegExp.test(id)) {
    errors.push(`id must match ${ID_PATTERN}`);
  }
  if (typeof version !== 'string' || !validSemver(version)) {
    errors.push('version must be a valid semver version');
  }
  if (!isNonEmptyString(title)) {
    errors.push('title must be a non-empty string');
  }

  if (!isObject(sdk) || !isObject(sdk.requires)) {
    errors.push('sdk.requires must be an object');
  } else {
    for (const [name, major] of Object.entries(sdk.requires)) {
      if (!Number.isInteger(major) || (major as number) < 1) {
        errors.push(`sdk.requires.${name} must be a positive integer major version`);
      }
    }
  }

  if (!isObject(shared)) {
    errors.push('shared must be an object');
  } else {
    for (const [name, range] of Object.entries(shared)) {
      if (typeof range !== 'string' || validRange(range) === null) {
        errors.push(`shared.${name} must be a valid semver range`);
      }
    }
  }

  if (!isObject(app)) {
    errors.push('app must be an object');
  } else {
    if (typeof app.id !== 'string' || !idRegExp.test(app.id)) {
      errors.push(`app.id must match ${ID_PATTERN}`);
    }
    if (!isNonEmptyString(app.title)) {
      errors.push('app.title must be a non-empty string');
    }
    if (app.euiIconType !== undefined && typeof app.euiIconType !== 'string') {
      errors.push('app.euiIconType must be a string');
    }
    if (
      app.category !== undefined &&
      !APP_CATEGORIES.includes(app.category as (typeof APP_CATEGORIES)[number])
    ) {
      errors.push(`app.category must be one of ${APP_CATEGORIES.join(', ')}`);
    }
    if (app.order !== undefined && typeof app.order !== 'number') {
      errors.push('app.order must be a number');
    }
    if (
      app.visibleIn !== undefined &&
      (!Array.isArray(app.visibleIn) ||
        app.visibleIn.some(
          (location) => !APP_VISIBLE_IN.includes(location as (typeof APP_VISIBLE_IN)[number])
        ))
    ) {
      errors.push(`app.visibleIn must only contain ${APP_VISIBLE_IN.join(', ')}`);
    }
  }

  if (!isObject(bundle) || !isNonEmptyString(bundle.entry)) {
    errors.push('bundle.entry must be a non-empty string');
  } else if (
    bundle.entry.startsWith('/') ||
    bundle.entry.includes('..') ||
    !bundle.entry.endsWith('.js')
  ) {
    errors.push('bundle.entry must be a relative path to a .js file inside the bundle directory');
  }

  return errors.length > 0
    ? { valid: false, errors }
    : { valid: true, manifest: input as unknown as RemoteAppManifest };
}
