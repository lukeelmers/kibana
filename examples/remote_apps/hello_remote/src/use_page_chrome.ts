/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { useEffect } from 'react';
import manifest from '../manifest.base.json';
import { RemoteContext } from './context';

/** Sets the breadcrumbs and document title for the current view. */
export const usePageChrome = (pageTitle: string) => {
  const { sdk, t } = RemoteContext.use();

  useEffect(() => {
    sdk.chrome.setBreadcrumbs([
      { text: t('title'), href: sdk.navigation.getUrlForApp(manifest.contributes.app.id) },
      { text: pageTitle },
    ]);
    sdk.chrome.setDocTitle(`${pageTitle} - ${t('title')}`);
  }, [sdk, t, pageTitle]);
};
