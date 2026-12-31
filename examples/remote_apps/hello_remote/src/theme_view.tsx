/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React, { useEffect, useState } from 'react';
import { EuiButtonEmpty, EuiDescriptionList, EuiSpacer, EuiText, useEuiTheme } from '@elastic/eui';
import { RemoteContext } from './context';
import { usePageChrome } from './use_page_chrome';

export const ThemeView = () => {
  const { sdk, t } = RemoteContext.use();
  usePageChrome(t('themeTab'));

  // plain data from the SDK, for app logic
  const [theme, setTheme] = useState(() => sdk.theme.get());
  useEffect(() => sdk.theme.subscribe(setTheme), [sdk]);

  // the host's EUI theme, through the shared EUI and emotion instances
  const { euiTheme } = useEuiTheme();

  return (
    <>
      <div
        data-test-subj="helloRemoteTheme"
        css={{
          padding: euiTheme.size.l,
          borderRadius: euiTheme.border.radius.medium,
          background: euiTheme.colors.backgroundBaseSubdued,
          border: euiTheme.border.thin,
        }}
      >
        <EuiDescriptionList
          type="column"
          listItems={[
            { title: t('darkMode'), description: theme.darkMode ? t('on') : t('off') },
            { title: t('themeName'), description: theme.name },
            { title: t('locale'), description: sdk.i18n.locale },
          ]}
        />
      </div>
      <EuiSpacer />
      <EuiText size="s" color="subdued">
        <p>{t('themeHint')}</p>
      </EuiText>
      <EuiSpacer size="s" />
      <EuiButtonEmpty iconType="home" onClick={() => sdk.navigation.navigateToApp('home')}>
        {t('openHome')}
      </EuiButtonEmpty>
    </>
  );
};
