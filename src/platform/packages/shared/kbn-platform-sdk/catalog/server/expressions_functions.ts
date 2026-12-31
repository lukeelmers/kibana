/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonValue, None } from '../types';
import { defineModule } from '../types';

/**
 * expressions.functions@1 (redesign, not recommended for porting)
 *
 * The 14 plugins that call `expressions.registerFunction` on the server are the expressions
 * family itself: canvas, charts, data, dataViews, eventAnnotation, lens, savedSearch and the
 * 7 `expression*` renderers. They register the same `common/` function definitions in the browser
 * and on the server, the interpreter calls `fn` once per pipeline step with the previous step's
 * output, and the handlers object carries an abort signal, inspector adapters, the search context
 * and variables.
 *
 * A callback contract is possible and specified below: function definitions as data, `fn` as a
 * callback with the datatable as JSON. We recommend against porting these plugins. Every step of
 * a pipeline would become a round trip, the functions are small and pure, and no plugin outside
 * the family needs to contribute expression functions today. The better move is to treat these
 * plugins as part of Kibana's rendering core and leave them in process. We list them as plugins
 * that never fit, and keep this contract only so an out-of-tree visualization could contribute 1
 * function if a real case appears.
 */

export interface ExpressionArgDeclaration {
  types: string[];
  help: string;
  required?: boolean;
  multi?: boolean;
  default?: JsonValue;
  options?: JsonValue[];
  aliases?: string[];
}

export interface ExpressionFunctionDeclaration {
  name: string;
  help: string;
  type: string;
  inputTypes: string[];
  args: Record<string, ExpressionArgDeclaration>;
}

export interface ExpressionsContributions {
  /** Extension point `expressions.Function`. */
  expressionFunctions: ExpressionFunctionDeclaration[];
}

export interface InvokeFunctionInput {
  name: string;
  /** Previous step output, e.g. a datatable `{ type: 'datatable', columns, rows }`. */
  input: JsonValue;
  args: JsonObject;
  /** Search context and variables, as data. */
  context: { searchContext?: JsonObject; variables?: JsonObject };
}

export interface ExpressionsCallbacks {
  /**
   * Runs 1 expression function step.
   *
   * Replaces `fn` of functions registered with `plugin.expressions.setup.registerFunction`
   * (14 plugins).
   */
  invokeFunction(input: InvokeFunctionInput): Promise<{ output: JsonValue }>;
}

export const EXPRESSIONS_FUNCTIONS_MODULE = defineModule<
  None,
  ExpressionsCallbacks,
  ExpressionsContributions
>({
  name: 'expressions.functions',
  side: 'server',
  version: '1.0',
  status: 'redesign',
  kinds: ['manifest', 'callbacks'],
  owner: '@elastic/kibana-dashboards',
  description:
    'Expression function definitions as data with an invoke callback. Not recommended for porting.',
  contributions: {
    expressionFunctions: {
      summary: 'Expression function declarations.',
      replaces: [{ api: 'plugin.expressions.setup.registerFunction', plugins: 14 }],
      since: '1.0',
      extensionPoint: 'expressions.Function',
      redesign: 'expressionsRegisterFunction',
    },
  },
  hostCalls: {},
  callbacks: {
    invokeFunction: {
      summary: 'Run 1 expression function step.',
      replaces: [{ api: 'plugin.expressions.setup.registerFunction', plugins: 14 }],
      since: '1.0',
      scope: 'any',
      redesign: 'expressionsRegisterFunction',
    },
  },
  permissions: [],
  omitted: [
    {
      api: 'plugin.expressions.setup.registerType',
      plugins: 2,
      reason: 'Expression types carry conversion functions; stay in process.',
    },
    {
      api: 'plugin.visualizations.setup.registerReadOnlyVisType',
      plugins: 10,
      reason: 'Legacy visualization types of the same family; stay in process.',
    },
  ],
});
