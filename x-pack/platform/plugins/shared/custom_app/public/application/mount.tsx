/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import type { AppMountParameters, CoreStart } from '@kbn/core/public';
import { App } from './app';
import { getServices } from '../services';
import { createSavedAppsClient } from './saved_apps_client';
import { registerBuiltinCapabilities } from '../../common/capabilities/manifests';

registerBuiltinCapabilities();

export const renderApp = (
  core: CoreStart,
  { element, history, onAppLeave }: AppMountParameters,
  onAppsChanged: () => void
) => {
  const { agentBuilder, embeddable } = getServices();
  const root = createRoot(element);
  root.render(
    core.rendering.addContext(
      <App
        history={history}
        client={createSavedAppsClient(core.http)}
        onAppsChanged={onAppsChanged}
        chrome={core.chrome}
        notifications={core.notifications}
        onAppLeave={onAppLeave}
        stateTransfer={embeddable.getStateTransfer()}
        canWriteDashboards={core.application.capabilities.dashboard_v2?.showWriteControls === true}
        canSave={core.application.capabilities.customApp?.save === true}
        http={core.http}
        canInstallPackages={core.application.capabilities.fleet?.all === true}
        agentBuilder={agentBuilder}
      />
    )
  );

  return () => root.unmount();
};
