/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useEffect, useState } from 'react';
import semverGt from 'semver/functions/gt';
import semverLte from 'semver/functions/lte';
import semverRcompare from 'semver/functions/rcompare';
import semverValid from 'semver/functions/valid';
import { EuiLoadingSpinner, EuiText } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import type { HttpStart } from '@kbn/core/public';
import { loadYaml } from '@kbn/yaml-loader';
import type { AppPackage } from './app_packages';

const FLEET_API_VERSION = '2023-10-31';

/** An entry of a package's changelog.yml, as the package spec writes it. */
interface ChangelogEntry {
  version: string;
  changes?: Array<{ description?: string; type?: string; link?: string }>;
}

export interface PackageChange {
  version: string;
  type?: string;
  description?: string;
}

/**
 * The changes from the installed version, not included, to the latest one, newest first, from the
 * changelog.yml of a package's latest version.
 */
export const toChanges = (
  parsed: unknown,
  installedVersion: string,
  latestVersion: string
): PackageChange[] =>
  (Array.isArray(parsed) ? (parsed as Array<ChangelogEntry | null>) : [])
    .filter(
      (entry): entry is ChangelogEntry =>
        typeof entry?.version === 'string' &&
        semverValid(entry.version) !== null &&
        semverGt(entry.version, installedVersion) &&
        semverLte(entry.version, latestVersion)
    )
    .sort((a, b) => semverRcompare(a.version, b.version))
    .flatMap(({ version, changes }) =>
      (Array.isArray(changes) ? changes : [])
        .filter((change) => change !== null && typeof change === 'object')
        .map(({ type, description }) => ({ version, type, description }))
    );

type ChangelogState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'missing' }
  | { status: 'success'; changes: PackageChange[] };

/**
 * The changes an update brings, from the changelog.yml Fleet serves out of the package's latest
 * version, as the changelog of a package's Integrations page reads it.
 */
export const PackageChangelog = ({ http, pkg }: { http: HttpStart; pkg: AppPackage }) => {
  const { name, installedVersion, latestVersion } = pkg;
  const [state, setState] = useState<ChangelogState>({ status: 'loading' });

  useEffect(() => {
    let isCurrent = true;
    const abortController = new AbortController();
    setState({ status: 'loading' });
    Promise.all([
      http.get<string>(
        `/api/fleet/epm/packages/${encodeURIComponent(name)}/${encodeURIComponent(
          latestVersion
        )}/changelog.yml`,
        { version: FLEET_API_VERSION, signal: abortController.signal }
      ),
      loadYaml(),
    ])
      .then(([text, yaml]) => {
        if (!isCurrent) return;
        setState({
          status: 'success',
          changes: toChanges(yaml.parse(text), installedVersion ?? '0.0.0', latestVersion),
        });
      })
      .catch((error) => {
        if (!isCurrent) return;
        // A package does not have to have a changelog. Fleet answers 404 for a file missing from
        // an installed or bundled package, but 500 for one the package registry answered 404 for.
        if (
          error?.response?.status === 404 ||
          error?.body?.statusCode === 404 ||
          /'404 [^']*' error response from package registry/.test(error?.body?.message ?? '')
        ) {
          setState({ status: 'missing' });
          return;
        }
        setState({
          status: 'error',
          message: error?.body?.message ?? (error instanceof Error ? error.message : `${error}`),
        });
      });
    return () => {
      isCurrent = false;
      abortController.abort();
    };
  }, [http, name, installedVersion, latestVersion]);

  if (state.status === 'loading') {
    return <EuiLoadingSpinner size="m" />;
  }

  if (state.status !== 'success' || state.changes.length === 0) {
    const message =
      state.status === 'error'
        ? i18n.translate('xpack.customApp.apps.changelog.error', {
            defaultMessage: 'The changelog could not be loaded: {message}',
            values: { message: state.message },
          })
        : state.status === 'missing'
        ? i18n.translate('xpack.customApp.apps.changelog.missing', {
            defaultMessage: 'This package has no changelog.',
          })
        : i18n.translate('xpack.customApp.apps.changelog.empty', {
            defaultMessage: 'The changelog lists no changes after {version}.',
            values: { version: installedVersion },
          });
    return (
      <EuiText size="s" color="subdued">
        <p>{message}</p>
      </EuiText>
    );
  }

  return (
    <EuiText size="s" data-test-subj={`customAppChangelog-${name}`}>
      <ul>
        {state.changes.map(({ version, type, description }, index) => (
          <li key={`${version}-${index}`}>
            {[version, type, description].filter(Boolean).join(' · ')}
          </li>
        ))}
      </ul>
    </EuiText>
  );
};
