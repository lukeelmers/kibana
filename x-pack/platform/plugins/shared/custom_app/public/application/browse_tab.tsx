/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useState } from 'react';
import { useHistory } from 'react-router-dom';
import {
  EuiBadge,
  EuiButton,
  EuiButtonEmpty,
  EuiCard,
  EuiEmptyPrompt,
  EuiFlexGrid,
  EuiFlexGroup,
  EuiFlexItem,
  EuiSpacer,
  EuiText,
  EuiTitle,
} from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import type { HttpStart, NotificationsStart } from '@kbn/core/public';
import type { AppPackage, AppPackagesClient } from './app_packages';
import { PackageContentsBadges } from './package_contents';
import { PackageIcon } from './package_icon';

const OWNER_GROUPS: Array<{ owner: AppPackage['owner']; title: string }> = [
  {
    owner: 'elastic',
    title: i18n.translate('xpack.customApp.apps.browse.fromElastic', {
      defaultMessage: 'From Elastic',
    }),
  },
  {
    owner: 'partner',
    title: i18n.translate('xpack.customApp.apps.browse.partners', { defaultMessage: 'Partners' }),
  },
  {
    owner: 'community',
    title: i18n.translate('xpack.customApp.apps.browse.community', { defaultMessage: 'Community' }),
  },
];

/** The Integrations page of a package, where its details and changelog are. */
/** The Fleet package page; its back link returns to the Apps page through returnAppId/returnPath. */
export const toPackageDetailsHref = (http: HttpStart, { name }: AppPackage, tab = 'overview') =>
  http.basePath.prepend(
    `/app/integrations/detail/${encodeURIComponent(name)}/${tab}?returnAppId=customApp&returnPath=?tab=installed`
  );

const toMessage = (error: unknown): string =>
  (error as { body?: { message?: string } })?.body?.message ??
  (error instanceof Error ? error.message : String(error));

/** The app packages, by who makes them, to install or open. */
export const BrowseTab = ({
  packages,
  client,
  http,
  notifications,
  canInstall,
  onInstalled,
}: {
  packages: AppPackage[];
  client: AppPackagesClient;
  http: HttpStart;
  notifications: NotificationsStart;
  /** Whether the user may install packages, which Fleet decides. */
  canInstall: boolean;
  onInstalled: () => void;
}) => {
  const history = useHistory();
  const [installing, setInstalling] = useState<string>();

  const install = async (pkg: AppPackage) => {
    setInstalling(pkg.name);
    try {
      await client.install(pkg);
      notifications.toasts.addSuccess(
        i18n.translate('xpack.customApp.apps.browse.installed', {
          defaultMessage: '{title} is installed',
          values: { title: pkg.title },
        })
      );
      onInstalled();
    } catch (error) {
      notifications.toasts.addDanger({
        title: i18n.translate('xpack.customApp.apps.browse.installError', {
          defaultMessage: '{title} could not be installed',
          values: { title: pkg.title },
        }),
        text: toMessage(error),
      });
    } finally {
      setInstalling(undefined);
    }
  };

  if (packages.length === 0) {
    return (
      <EuiEmptyPrompt
        iconType="package"
        title={
          <h2>
            {i18n.translate('xpack.customApp.apps.browse.emptyTitle', {
              defaultMessage: 'No apps to install',
            })}
          </h2>
        }
        body={
          <p>
            {i18n.translate('xpack.customApp.apps.browse.emptyBody', {
              defaultMessage:
                'Packages in the Kibana apps category of Integrations are listed here once Fleet can install them.',
            })}
          </p>
        }
      />
    );
  }

  const renderCard = (pkg: AppPackage) => {
    const [firstAppId] = pkg.appIds;
    const primaryAction = pkg.installedVersion
      ? firstAppId && (
          <EuiButton
            size="s"
            onClick={() => history.push(`/view/${encodeURIComponent(firstAppId)}`)}
            data-test-subj="customAppPackageOpen"
          >
            {i18n.translate('xpack.customApp.apps.browse.open', { defaultMessage: 'Open' })}
          </EuiButton>
        )
      : canInstall && (
          <EuiButton
            size="s"
            fill
            isLoading={installing === pkg.name}
            isDisabled={installing !== undefined && installing !== pkg.name}
            onClick={() => install(pkg)}
            data-test-subj="customAppPackageInstall"
          >
            {i18n.translate('xpack.customApp.apps.browse.install', { defaultMessage: 'Install' })}
          </EuiButton>
        );

    // Grid tracks are `1fr`, which grows to fit content unless items may shrink, so every card
    // keeps the same width. The card fills its item, so cards in a row share a height and their
    // footers line up.
    return (
      <EuiFlexItem key={pkg.name} css={{ minWidth: 0 }}>
        <EuiCard
          css={{ flexGrow: 1, overflowWrap: 'anywhere' }}
          textAlign="left"
          hasBorder
          icon={<PackageIcon http={http} iconPath={pkg.iconPath} size="xl" />}
          title={pkg.title}
          titleSize="xs"
          description={pkg.description}
          footer={
            <EuiFlexGroup direction="column" gutterSize="s" responsive={false}>
              <EuiFlexItem grow={false}>
                <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false} wrap>
                  <EuiFlexItem grow={false}>
                    <EuiText size="xs" color="subdued">
                      {`v${pkg.installedVersion ?? pkg.latestVersion}`}
                    </EuiText>
                  </EuiFlexItem>
                  <PackageContentsBadges client={client} pkg={pkg} />
                  {pkg.hasUpdate && (
                    <EuiFlexItem grow={false}>
                      <EuiBadge color="warning">
                        {i18n.translate('xpack.customApp.apps.browse.updateAvailable', {
                          defaultMessage: 'Update available',
                        })}
                      </EuiBadge>
                    </EuiFlexItem>
                  )}
                  {pkg.installedVersion && (
                    <EuiFlexItem grow={false}>
                      <EuiBadge color="success" iconType="check">
                        {i18n.translate('xpack.customApp.apps.browse.installedBadge', {
                          defaultMessage: 'Installed',
                        })}
                      </EuiBadge>
                    </EuiFlexItem>
                  )}
                </EuiFlexGroup>
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiFlexGroup
                  gutterSize="s"
                  alignItems="center"
                  justifyContent="flexEnd"
                  responsive={false}
                >
                  <EuiFlexItem grow={false}>
                    <EuiButtonEmpty size="s" href={toPackageDetailsHref(http, pkg)}>
                      {i18n.translate('xpack.customApp.apps.browse.details', {
                        defaultMessage: 'Details',
                      })}
                    </EuiButtonEmpty>
                  </EuiFlexItem>
                  {primaryAction && <EuiFlexItem grow={false}>{primaryAction}</EuiFlexItem>}
                </EuiFlexGroup>
              </EuiFlexItem>
            </EuiFlexGroup>
          }
          data-test-subj={`customAppPackage-${pkg.name}`}
        />
      </EuiFlexItem>
    );
  };

  return (
    <>
      {OWNER_GROUPS.map(({ owner, title }) => {
        const owned = packages.filter((pkg) => pkg.owner === owner);
        if (owned.length === 0) return null;
        return (
          <React.Fragment key={owner}>
            <EuiTitle size="xs">
              <h2>{title}</h2>
            </EuiTitle>
            <EuiSpacer size="m" />
            <EuiFlexGrid columns={3} gutterSize="l">
              {owned.map(renderCard)}
            </EuiFlexGrid>
            <EuiSpacer size="xl" />
          </React.Fragment>
        );
      })}
    </>
  );
};
