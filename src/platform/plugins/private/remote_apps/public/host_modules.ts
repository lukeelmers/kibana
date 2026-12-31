/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Every SDK module version this host serves, advertised to remotes. A small table on its own so
 * the page-load bundle does not include the module implementations (`create_sdk.ts`, loaded on
 * first mount). `create_sdk.test.ts` checks that it matches the implementations.
 */
export const HOST_SDK_MODULES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  http: ['1.0'],
  notifications: ['1.0'],
  chrome: ['1.0'],
  navigation: ['1.0'],
  capabilities: ['1.0'],
  uiSettings: ['1.0'],
  i18n: ['1.0'],
  theme: ['1.0'],
  rendering: ['1.0'],
});

/** Entry contract versions this host speaks. */
export const HOST_PROTOCOLS: readonly number[] = Object.freeze([1]);
