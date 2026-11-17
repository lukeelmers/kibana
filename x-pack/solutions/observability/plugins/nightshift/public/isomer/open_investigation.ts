/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { AgentBuilderPluginStart } from '@kbn/agent-builder-browser';
import { resolveText } from '@kbn/custom-app-common';
import { registerOpenInvestigationAction } from '../../common/isomer/open_investigation_action';

/** Opens the investigation in the Agent Builder conversation details flyout, as the Nightshift page does. */
export const registerBrowserOpenInvestigationAction = (agentBuilder?: AgentBuilderPluginStart) =>
  registerOpenInvestigationAction((action, { input, state, drop }) => {
    const conversationId = resolveText(action.investigation, { state, row: input.row });
    if (!agentBuilder) {
      drop('Agent Builder is not available');
    } else if (typeof conversationId !== 'string' || conversationId === '') {
      drop('The row has no investigation id');
    } else {
      void agentBuilder.openConversationDetails({ conversationId });
    }
  });
