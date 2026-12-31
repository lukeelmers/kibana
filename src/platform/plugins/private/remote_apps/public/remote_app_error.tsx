/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React from 'react';
import { EuiCode, EuiEmptyPrompt, EuiText } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import type { CompatibilityResult, RemoteAppManifest } from '@kbn/platform-sdk-browser';

const describeSdkMismatch = ({ module, required, provided }: CompatibilityResult['sdk'][number]) =>
  i18n.translate('remoteApps.incompatible.sdkModule', {
    defaultMessage:
      'SDK module {module}@{required} is required; this Kibana provides {provided, select, none {no version of it} other {{provided}}}.',
    values: {
      module,
      required,
      provided: provided.length ? provided.map((major) => `${module}@${major}`).join(', ') : 'none',
    },
  });

const describeSharedMismatch = ({ name, range, provided }: CompatibilityResult['shared'][number]) =>
  i18n.translate('remoteApps.incompatible.sharedDependency', {
    defaultMessage:
      'Shared dependency {name} {range} is required; this Kibana provides {provided, select, none {no version of it} other {{provided}}}.',
    values: { name, range, provided: provided ?? 'none' },
  });

export const IncompatibleRemoteApp = ({
  manifest,
  compatibility,
}: {
  manifest: RemoteAppManifest;
  compatibility: CompatibilityResult;
}) => (
  <EuiEmptyPrompt
    iconType="warning"
    color="danger"
    data-test-subj="remoteAppIncompatible"
    title={
      <h2>
        {i18n.translate('remoteApps.incompatible.title', {
          defaultMessage: '{title} is not compatible with this version of Kibana',
          values: { title: manifest.title },
        })}
      </h2>
    }
    body={
      <EuiText size="s" textAlign="left">
        <p>
          {i18n.translate('remoteApps.incompatible.description', {
            defaultMessage: 'Version {version} of {id} needs:',
            values: { version: manifest.version, id: manifest.id },
          })}
        </p>
        <ul>
          {compatibility.sdk.map((mismatch) => (
            <li key={`sdk-${mismatch.module}`}>{describeSdkMismatch(mismatch)}</li>
          ))}
          {compatibility.shared.map((mismatch) => (
            <li key={`shared-${mismatch.name}`}>{describeSharedMismatch(mismatch)}</li>
          ))}
        </ul>
        <p>
          {i18n.translate('remoteApps.incompatible.override', {
            defaultMessage: 'To load it anyway for testing, set {setting} in kibana.yml.',
            values: { setting: 'remoteApps.allowIncompatible: true' },
          })}
        </p>
      </EuiText>
    }
  />
);

export const RemoteAppFailure = ({
  manifest,
  error,
}: {
  manifest: RemoteAppManifest;
  error: Error;
}) => (
  <EuiEmptyPrompt
    iconType="error"
    color="danger"
    data-test-subj="remoteAppFailure"
    title={
      <h2>
        {i18n.translate('remoteApps.failure.title', {
          defaultMessage: '{title} could not be started',
          values: { title: manifest.title },
        })}
      </h2>
    }
    body={
      <EuiText size="s">
        <EuiCode>{error.message}</EuiCode>
      </EuiText>
    }
  />
);
