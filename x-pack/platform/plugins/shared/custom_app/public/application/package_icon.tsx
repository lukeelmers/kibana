/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { EuiIcon, type EuiIconProps } from '@elastic/eui';
import type { HttpStart } from '@kbn/core/public';

/** A package's icon as Fleet serves it, as Integrations shows it, or a package when it has none. */
export const PackageIcon = ({
  http,
  iconPath,
  ...props
}: { http: HttpStart; iconPath?: string } & Omit<EuiIconProps, 'type'>) => (
  <EuiIcon type={iconPath ? http.basePath.prepend(iconPath) : 'package'} {...props} />
);
