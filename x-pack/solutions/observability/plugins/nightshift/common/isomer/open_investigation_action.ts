/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z, lazySchema } from '@kbn/zod/v4';
import {
  defineAction,
  MAX_STATE_STRING_LENGTH,
  registerAction,
  type ActionHandler,
  type ActionOf,
} from '@kbn/custom-app-registry';

export const openInvestigationAction = defineAction({
  kind: 'action',
  id: 'investigation',
  version: 1,
  props: lazySchema(() =>
    z.object({
      investigation: z
        .string()
        .min(1)
        .max(MAX_STATE_STRING_LENGTH)
        .describe(
          'The id of the investigation, which is that of its conversation: a text that may use {{row.<column>}} and {{state.<key>}}.'
        ),
    })
  ),
  doc: {
    summary: 'Opens a Nightshift investigation in its details flyout, as the Nightshift page does.',
    whenToUse: 'To show the investigation of a clicked row.',
    example: { investigation: '{{row.id}}' },
  },
  validate: (action, { nodeId, checkText, issue }) => {
    checkText(action.investigation).forEach((problem) =>
      issue(`Node "${nodeId}": the investigation ${problem}`)
    );
  },
});

export type OpenInvestigationAction = ActionOf<typeof openInvestigationAction>;

declare module '@kbn/custom-app-registry' {
  interface ActionTypeMap {
    investigation: OpenInvestigationAction;
  }
}

/** Lets an app open an investigation. The browser also says how. */
export const registerOpenInvestigationAction = (
  handler?: ActionHandler<OpenInvestigationAction>
): void => registerAction(openInvestigationAction, handler);
