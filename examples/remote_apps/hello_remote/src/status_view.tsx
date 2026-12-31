/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  EuiButton,
  EuiCallOut,
  EuiDescriptionList,
  EuiFlexGroup,
  EuiFlexItem,
  EuiLoadingSpinner,
  EuiSpacer,
} from '@elastic/eui';
import { RemoteContext } from './context';
import { usePageChrome } from './use_page_chrome';

/** The parts of the GET /api/status response this view uses. */
interface KibanaStatus {
  version: { number: string };
  status: { overall: { level: string; summary: string } };
}

export const StatusView = () => {
  const { sdk, t } = RemoteContext.use();
  usePageChrome(t('statusTab'));

  const [status, setStatus] = useState<KibanaStatus>();
  const [error, setError] = useState<string>();

  const loadStatus = useCallback(
    async ({ notify }: { notify: boolean }) => {
      try {
        const response = await sdk.http.get<KibanaStatus>('/api/status');
        setStatus(response);
        setError(undefined);
        if (notify) {
          sdk.notifications.success({
            title: t('refreshed'),
            text: response.status.overall.summary,
          });
        }
      } catch (e: unknown) {
        // the SDK rejects with a PlatformSdkError ({ code, message, statusCode?, details? })
        const { code, message } = (e ?? {}) as { code?: string; message?: string };
        if (code === 'scope_closed') {
          // the app unmounted while the request was in flight; the host revoked the SDK
          return;
        }
        setError(message ?? String(e));
        sdk.notifications.danger({ title: t('refreshFailed'), text: message });
      }
    },
    [sdk, t]
  );

  useEffect(() => {
    loadStatus({ notify: false });
  }, [loadStatus]);

  if (error) {
    return (
      <EuiCallOut announceOnMount color="danger" iconType="error" title={t('refreshFailed')} />
    );
  }
  if (!status) {
    return <EuiLoadingSpinner size="l" aria-label={t('loading')} />;
  }

  return (
    <>
      <EuiDescriptionList
        type="column"
        data-test-subj="helloRemoteStatus"
        listItems={[
          { title: t('kibanaVersion'), description: status.version.number },
          { title: t('overallStatus'), description: status.status.overall.level },
          { title: t('statusSummary'), description: status.status.overall.summary },
        ]}
      />
      <EuiSpacer />
      <EuiFlexGroup gutterSize="s" responsive={false}>
        <EuiFlexItem grow={false}>
          <EuiButton
            iconType="refresh"
            onClick={() => loadStatus({ notify: true })}
            data-test-subj="helloRemoteRefresh"
          >
            {t('refresh')}
          </EuiButton>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiButton
            color="warning"
            onClick={() => sdk.notifications.warning({ title: t('warning') })}
            data-test-subj="helloRemoteWarn"
          >
            {t('warn')}
          </EuiButton>
        </EuiFlexItem>
      </EuiFlexGroup>
    </>
  );
};
