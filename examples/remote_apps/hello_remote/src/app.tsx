/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React, { useMemo } from 'react';
import { Route, Router, Switch, useHistory, useLocation } from 'react-router-dom';
import { EuiPageTemplate } from '@elastic/eui';
import type { PlatformSdk, RemoteAppMountParams } from '@kbn/platform-sdk-browser';
import { createTranslate } from './messages';
import { RemoteContext } from './context';
import { StatusView } from './status_view';
import { ThemeView } from './theme_view';

const Layout = () => {
  const history = useHistory();
  const { pathname } = useLocation();
  const { t } = RemoteContext.use();

  const onThemeView = pathname.startsWith('/theme');
  const tabs = [
    {
      label: t('statusTab'),
      isSelected: !onThemeView,
      onClick: () => history.push('/'),
      'data-test-subj': 'helloRemoteTab-status',
    },
    {
      label: t('themeTab'),
      isSelected: onThemeView,
      onClick: () => history.push('/theme'),
      'data-test-subj': 'helloRemoteTab-theme',
    },
  ];

  return (
    <EuiPageTemplate restrictWidth={900} data-test-subj="helloRemoteApp">
      <EuiPageTemplate.Header pageTitle={t('title')} description={t('intro')} tabs={tabs} />
      <EuiPageTemplate.Section>
        <Switch>
          <Route path="/theme">
            <ThemeView />
          </Route>
          <Route path="/">
            <StatusView />
          </Route>
        </Switch>
      </EuiPageTemplate.Section>
    </EuiPageTemplate>
  );
};

export const App = ({
  sdk,
  history,
}: {
  sdk: PlatformSdk;
  history: RemoteAppMountParams['history'];
}) => {
  const value = useMemo(() => ({ sdk, t: createTranslate(sdk.i18n.locale) }), [sdk]);
  return (
    <RemoteContext.Provider value={value}>
      <Router history={history}>
        <Layout />
      </Router>
    </RemoteContext.Provider>
  );
};
