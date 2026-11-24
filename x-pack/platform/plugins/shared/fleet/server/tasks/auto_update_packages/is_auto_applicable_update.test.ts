/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { isAutoApplicableUpdate } from './is_auto_applicable_update';

describe('isAutoApplicableUpdate', () => {
  it.each([
    ['1.2.3', '1.2.4'],
    ['1.2.3', '1.3.0'],
    ['1.2.0', '1.3.0'],
    ['0.1.0', '0.1.1'],
    ['0.0.1', '0.0.2'],
  ])('applies %s to %s', (installed, latest) => {
    expect(isAutoApplicableUpdate(installed, latest)).toBe(true);
  });

  it.each([
    ['1.2.3', '2.0.0'],
    ['1.9.0', '2.0.0'],
    ['0.1.1', '0.2.0'],
    ['0.9.0', '1.0.0'],
    ['1.2.3', '1.2.3'],
    ['1.2.3', '1.2.2'],
    ['0.1.1', '0.1.0'],
  ])('leaves %s to %s for review', (installed, latest) => {
    expect(isAutoApplicableUpdate(installed, latest)).toBe(false);
  });
});
