/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useState } from 'react';
import {
  EuiBadge,
  EuiBasicTable,
  EuiButton,
  EuiButtonEmpty,
  EuiEmptyPrompt,
  EuiFlexGroup,
  EuiFlexItem,
  EuiProgress,
  EuiSpacer,
  EuiText,
  type EuiBasicTableColumn,
} from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import type { HttpStart, NotificationsStart } from '@kbn/core/public';
import type { AppPackage, AppPackagesClient } from './app_packages';
import { toPackageDetailsHref } from './browse_tab';
import { PackageChangelog } from './package_changelog';
import { PackageIcon } from './package_icon';

const NEEDS_REVIEW = i18n.translate('xpack.customApp.apps.updates.needsReview', {
  defaultMessage: 'Needs review',
});
const AUTO = i18n.translate('xpack.customApp.apps.updates.auto', { defaultMessage: 'Auto' });

/** The installed app packages that have a newer version, to update together. */
export const UpdatesTab = ({
  packages,
  client,
  http,
  notifications,
  canInstall,
  onUpdated,
}: {
  packages: AppPackage[];
  client: AppPackagesClient;
  http: HttpStart;
  notifications: NotificationsStart;
  canInstall: boolean;
  onUpdated: () => void;
}) => {
  const [selected, setSelected] = useState<AppPackage[]>([]);
  const [updating, setUpdating] = useState<AppPackage[]>([]);
  // The packages whose changelog is open under their row.
  const [expanded, setExpanded] = useState<string[]>([]);
  const isUpdating = updating.length > 0;

  const update = async () => {
    setUpdating(selected);
    try {
      const failed = await client.upgrade(selected);
      const updated = selected.filter(({ name }) => !failed.includes(name));
      if (updated.length > 0) {
        notifications.toasts.addSuccess(
          i18n.translate('xpack.customApp.apps.updates.updated', {
            defaultMessage: 'Updated {titles}',
            values: { titles: updated.map(({ title }) => title).join(', ') },
          })
        );
      }
      if (failed.length > 0) {
        notifications.toasts.addDanger(
          i18n.translate('xpack.customApp.apps.updates.failed', {
            defaultMessage: 'Could not update {names}. See Integrations for details.',
            values: { names: failed.join(', ') },
          })
        );
      }
    } catch (error) {
      notifications.toasts.addDanger({
        title: i18n.translate('xpack.customApp.apps.updates.error', {
          defaultMessage: 'The update failed',
        }),
        text:
          (error as { body?: { message?: string } })?.body?.message ??
          (error instanceof Error ? error.message : String(error)),
      });
    } finally {
      setUpdating([]);
      setSelected([]);
      onUpdated();
    }
  };

  if (packages.length === 0) {
    return (
      <EuiEmptyPrompt
        iconType="checkCircleFill"
        iconColor="success"
        title={
          <h2>
            {i18n.translate('xpack.customApp.apps.updates.emptyTitle', {
              defaultMessage: 'Your apps are up to date',
            })}
          </h2>
        }
      />
    );
  }

  const columns: Array<EuiBasicTableColumn<AppPackage>> = [
    {
      field: 'title',
      name: i18n.translate('xpack.customApp.apps.updates.column.name', { defaultMessage: 'Name' }),
      render: (title: string, pkg: AppPackage) => (
        <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
          <EuiFlexItem grow={false}>
            <PackageIcon http={http} iconPath={pkg.iconPath} />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>{title}</EuiFlexItem>
        </EuiFlexGroup>
      ),
    },
    {
      field: 'installedVersion',
      name: i18n.translate('xpack.customApp.apps.updates.column.installed', {
        defaultMessage: 'Installed',
      }),
    },
    {
      field: 'latestVersion',
      name: i18n.translate('xpack.customApp.apps.updates.column.latest', {
        defaultMessage: 'Latest',
      }),
      render: (latestVersion: string, { autoUpdate, isMajorUpdate }: AppPackage) => (
        <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
          <EuiFlexItem grow={false}>{latestVersion}</EuiFlexItem>
          {autoUpdate && (
            <EuiFlexItem grow={false}>
              {isMajorUpdate ? (
                <EuiBadge color="warning">{NEEDS_REVIEW}</EuiBadge>
              ) : (
                <EuiBadge color="hollow" iconType="refresh">
                  {AUTO}
                </EuiBadge>
              )}
            </EuiFlexItem>
          )}
        </EuiFlexGroup>
      ),
    },
    {
      name: i18n.translate('xpack.customApp.apps.updates.column.changes', {
        defaultMessage: 'Changes',
      }),
      render: ({ name }: AppPackage) => {
        const isExpanded = expanded.includes(name);
        return (
          <EuiButtonEmpty
            size="xs"
            flush="left"
            iconType={isExpanded ? 'chevronSingleUp' : 'chevronSingleDown'}
            aria-expanded={isExpanded}
            onClick={() =>
              setExpanded((open) =>
                isExpanded ? open.filter((other) => other !== name) : [...open, name]
              )
            }
            data-test-subj={`customAppChangelogToggle-${name}`}
          >
            {isExpanded
              ? i18n.translate('xpack.customApp.apps.updates.hideChangelog', {
                  defaultMessage: 'Hide changelog',
                })
              : i18n.translate('xpack.customApp.apps.updates.showChangelog', {
                  defaultMessage: 'View changelog',
                })}
          </EuiButtonEmpty>
        );
      },
    },
    {
      name: i18n.translate('xpack.customApp.apps.updates.column.actions', {
        defaultMessage: 'Actions',
      }),
      width: '80px',
      actions: [
        {
          name: i18n.translate('xpack.customApp.apps.updates.details', {
            defaultMessage: 'Details',
          }),
          description: i18n.translate('xpack.customApp.apps.updates.detailsDescription', {
            defaultMessage: 'Open the package in Integrations',
          }),
          icon: 'gear' as const,
          type: 'icon' as const,
          href: (pkg: AppPackage) => toPackageDetailsHref(http, pkg),
          'data-test-subj': 'customAppUpdateDetails',
        },
      ],
    },
  ];

  return (
    <>
      <EuiFlexGroup alignItems="center" justifyContent="spaceBetween" responsive={false}>
        <EuiFlexItem grow={false}>
          <EuiText size="s" color="subdued">
            {isUpdating
              ? i18n.translate('xpack.customApp.apps.updates.progress', {
                  defaultMessage:
                    'Updating {count, plural, one {# package} other {# packages}}. This can take a minute.',
                  values: { count: updating.length },
                })
              : i18n.translate('xpack.customApp.apps.updates.summary', {
                  defaultMessage:
                    '{count, plural, one {# app package has} other {# app packages have}} a newer version.',
                  values: { count: packages.length },
                })}
          </EuiText>
        </EuiFlexItem>
        {canInstall && (
          <EuiFlexItem grow={false}>
            <EuiButton
              fill
              iconType="refresh"
              isLoading={isUpdating}
              isDisabled={selected.length === 0}
              onClick={update}
              data-test-subj="customAppUpdateSelected"
            >
              {i18n.translate('xpack.customApp.apps.updates.updateSelected', {
                defaultMessage: 'Update selected',
              })}
            </EuiButton>
          </EuiFlexItem>
        )}
      </EuiFlexGroup>
      <EuiSpacer size="m" />
      {isUpdating && <EuiProgress size="xs" color="accent" />}
      <EuiBasicTable
        tableCaption={i18n.translate('xpack.customApp.apps.updates.tableCaption', {
          defaultMessage: 'App packages with updates',
        })}
        items={packages}
        itemId="name"
        columns={columns}
        itemIdToExpandedRowMap={Object.fromEntries(
          packages
            .filter(({ name }) => expanded.includes(name))
            .map((pkg) => [pkg.name, <PackageChangelog http={http} pkg={pkg} />])
        )}
        selection={
          canInstall
            ? {
                selected,
                selectable: () => !isUpdating,
                onSelectionChange: setSelected,
              }
            : undefined
        }
      />
    </>
  );
};
