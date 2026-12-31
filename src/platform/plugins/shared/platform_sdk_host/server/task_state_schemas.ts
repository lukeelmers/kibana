/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { ObjectType } from '@kbn/config-schema';

/**
 * An object schema that accepts any keys, also when Task Manager tightens it (`extendsDeep` with
 * `unknowns: 'forbid'` on writes): the plugin owns its state's shape.
 */
class OpaqueStateSchema extends ObjectType {
  constructor() {
    super({}, { unknowns: 'allow' });
  }
  public extendsDeep() {
    return this;
  }
}

/** Versions 1 to `latest`, each accepting any object and migrating nothing. */
export function opaqueStateSchemas(latest: number) {
  const versions: Record<
    number,
    { schema: ObjectType; up: (state: Record<string, unknown>) => Record<string, unknown> }
  > = {};
  for (let version = 1; version <= latest; version++) {
    versions[version] = { schema: new OpaqueStateSchema(), up: (state) => state };
  }
  return versions;
}
