/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { EuiBadge, EuiFlexItem } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import {
  usePackageContents,
  type AppPackage,
  type AppPackagesClient,
  type PackageContents,
} from './app_packages';

const LABELS: Record<keyof PackageContents, (count: number) => string> = {
  apps: (count) =>
    i18n.translate('xpack.customApp.apps.contents.apps', {
      defaultMessage: '{count, plural, one {UI} other {# UI}}',
      values: { count },
    }),
  workflows: (count) =>
    i18n.translate('xpack.customApp.apps.contents.workflows', {
      defaultMessage: '{count, plural, one {# workflow} other {# workflows}}',
      values: { count },
    }),
  skills: (count) =>
    i18n.translate('xpack.customApp.apps.contents.skills', {
      defaultMessage: '{count, plural, one {# skill} other {# skills}}',
      values: { count },
    }),
  connectorTypes: (count) =>
    i18n.translate('xpack.customApp.apps.contents.connectorTypes', {
      defaultMessage: '{count, plural, one {# connector type} other {# connector types}}',
      values: { count },
    }),
};

/** What a package has, in a fixed order, as labels such as "UI" and "3 workflows". */
const toLabels = (contents: PackageContents) =>
  (Object.keys(LABELS) as Array<keyof PackageContents>)
    .filter((kind) => contents[kind] > 0)
    .map((kind) => LABELS[kind](contents[kind]));

/** A chip per kind of content a package has, as flex items to put in a row. */
export const PackageContentsBadges = ({
  client,
  pkg,
}: {
  client: AppPackagesClient;
  pkg: AppPackage;
}) => {
  const contents = usePackageContents(client, pkg);
  if (!contents) return null;
  return (
    <>
      {toLabels(contents).map((label) => (
        <EuiFlexItem grow={false} key={label}>
          <EuiBadge color="hollow">{label}</EuiBadge>
        </EuiFlexItem>
      ))}
    </>
  );
};
