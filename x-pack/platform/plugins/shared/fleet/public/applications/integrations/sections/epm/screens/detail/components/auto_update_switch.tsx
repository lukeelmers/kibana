/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { i18n } from '@kbn/i18n';
import { FormattedMessage } from '@kbn/i18n-react';
import { EuiSwitch, EuiSpacer, EuiText, EuiFlexGroup, EuiFlexItem, EuiIcon } from '@elastic/eui';

interface Props {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}

export const AutoUpdateSwitch: React.FunctionComponent<Props> = ({
  checked,
  disabled = false,
  onChange,
}) => (
  <>
    <EuiSwitch
      label={i18n.translate('xpack.fleet.integrations.settings.autoUpdateLabel', {
        defaultMessage: 'Update automatically',
      })}
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      data-test-subj="epmSettings.autoUpdateSwitch"
    />
    <EuiSpacer size="s" />
    <EuiText color="subdued" size="xs">
      <EuiFlexGroup alignItems="center" gutterSize="none">
        <EuiFlexItem grow={false}>
          <EuiIcon type="info" aria-hidden={true} />
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <FormattedMessage
            id="xpack.fleet.integrations.settings.autoUpdateDescription"
            defaultMessage="Minor and patch updates install automatically. Major updates wait for you."
          />
        </EuiFlexItem>
      </EuiFlexGroup>
    </EuiText>
  </>
);
