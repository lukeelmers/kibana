/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import {
  EuiBadge,
  EuiButton,
  EuiConfirmModal,
  EuiEmptyPrompt,
  EuiFlexGroup,
  EuiFlexItem,
  EuiIcon,
  EuiIconTip,
  EuiInMemoryTable,
  EuiLink,
  EuiLoadingSpinner,
  EuiNotificationBadge,
  EuiPageTemplate,
  EuiSwitch,
  EuiText,
  type EuiBasicTableColumn,
  type EuiTableActionsColumnType,
  type SearchFilterConfig,
} from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import { KbnDangerCallout } from '@kbn/ui-callout';
import type { AppDocument } from '@kbn/custom-app-common';
import { MAX_APP_TITLE_LENGTH } from '../../common/constants';
import type { AppServices } from './app';
import { createAppPackagesClient, useAppPackages, type AppPackage } from './app_packages';
import { BrowseTab, toPackageDetailsHref } from './browse_tab';
import { MANAGED_LABEL } from './managed_badge';
import { PackageContentsBadges } from './package_contents';
import { PackageIcon } from './package_icon';
import { UpdatesTab } from './updates_tab';
import { useAppsMadeInChat } from './use_apps_made_in_chat';
import { usePackageUpgraded, type PackageUpgradedEvent } from '../data/use_live_refresh';
import type { SavedAppList, SavedAppListItem } from './saved_apps_client';

type Tab = 'installed' | 'browse' | 'updates';

/** As many as the side navigation lists. The list is searched and sorted in the browser. */
const MAX_LISTED_APPS = 100;

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; list: SavedAppList };

const toMessage = (error: unknown): string =>
  (error as { body?: { message?: string } })?.body?.message ??
  (error instanceof Error ? error.message : String(error));

const CUSTOM_LABEL = i18n.translate('xpack.customApp.apps.custom', {
  defaultMessage: 'Custom',
});

const AUTO_UPDATE_LABEL = i18n.translate('xpack.customApp.apps.autoUpdate', {
  defaultMessage: 'Auto-update',
});

const AUTO_UPDATE_TOOLTIP = i18n.translate('xpack.customApp.apps.autoUpdateTooltip', {
  defaultMessage:
    'Minor and patch updates install automatically. Major updates wait for you in Updates.',
});

/**
 * A row of Installed: an installed package, or an app that no installed package owns, such as one
 * made here or a clone.
 */
interface InstalledRow {
  id: string;
  title: string;
  description: string;
  /**
   * Searchable as `type:custom`. A managed app is listed by itself only when its package is not
   * listed, such as when Fleet could not be read.
   */
  type: 'package' | 'managed' | 'custom';
  /** The installed package, as Fleet lists it. */
  pkg?: AppPackage;
  /** The app of the row, when it is not a package's. */
  app?: SavedAppListItem;
  /** The app the row opens: its own, or the package's first UI. Absent for a package without one. */
  openAppId?: string;
  /** The app the title links to: its own, or the package's only UI. */
  titleAppId?: string;
}

/** One row per installed package, and one per app that no installed package owns. */
const toRows = (apps: SavedAppListItem[], packages: AppPackage[]): InstalledRow[] => {
  const installed = packages.filter(({ installedVersion }) => installedVersion !== undefined);
  const packageRows = installed.map((pkg): InstalledRow => {
    const [firstAppId] = pkg.appIds;
    return {
      id: `package:${pkg.name}`,
      title: pkg.title,
      description: pkg.description ?? '',
      type: 'package',
      pkg,
      openAppId: firstAppId,
      titleAppId: pkg.appIds.length === 1 ? firstAppId : undefined,
    };
  });
  const appRows = apps
    .filter((app) => !app.managed || !installed.some(({ name }) => name === app.package?.name))
    .map(
      (app): InstalledRow => ({
        id: `app:${app.id}`,
        title: app.title,
        description: app.description ?? '',
        type: app.managed ? 'managed' : 'custom',
        app,
        openAppId: app.id,
        titleAppId: app.id,
      })
    );
  return [...packageRows, ...appRows];
};

const LoadingPrompt = ({ title }: { title: string }) => (
  <EuiEmptyPrompt icon={<EuiLoadingSpinner size="xl" />} title={<h2>{title}</h2>} />
);

const toTab = (search: string): Tab => {
  const tab = new URLSearchParams(search).get('tab');
  return tab === 'browse' || tab === 'updates' ? tab : 'installed';
};

/** The Apps page: the apps that are here, the packages that add apps, and their updates. */
export const ListPage = ({
  client,
  onAppsChanged,
  chrome,
  notifications,
  canSave,
  agentBuilder,
  http,
  canInstallPackages,
}: AppServices) => {
  const history = useHistory();
  const tab = toTab(useLocation().search);
  const deleteTitleId = useId();
  const [reloads, setReloads] = useState(0);
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [toDelete, setToDelete] = useState<SavedAppListItem>();

  const packagesClient = useMemo(() => createAppPackagesClient(http), [http]);
  const { state: packagesState, reload: reloadPackages } = useAppPackages(packagesClient);
  const packages = packagesState.status === 'success' ? packagesState.packages : [];
  const updates = packages.filter(({ hasUpdate }) => hasUpdate);

  // An installed or updated package changes the apps, and what the side navigation lists.
  const onPackagesChanged = useCallback(() => {
    reloadPackages();
    setReloads((count) => count + 1);
    onAppsChanged();
  }, [onAppsChanged, reloadPackages]);

  // Fleet upgrades the packages that have auto-update on by itself: the page shows the new version.
  // The packages are read from a ref, so that the events are not subscribed to again per render.
  const packagesRef = useRef(packages);
  packagesRef.current = packages;
  const onPackageUpgraded = useCallback(
    ({ name, version }: PackageUpgradedEvent) => {
      const title = packagesRef.current.find((pkg) => pkg.name === name)?.title ?? name;
      notifications.toasts.addSuccess(
        i18n.translate('xpack.customApp.apps.autoUpdated', {
          defaultMessage: '{title} updated to {version}',
          values: { title, version },
        })
      );
      onPackagesChanged();
    },
    [notifications, onPackagesChanged]
  );
  usePackageUpgraded(http, onPackageUpgraded);

  // The switch moves at once, and back if Fleet could not save it. Fleet's list is the truth again
  // once it is read.
  const [pendingAutoUpdate, setPendingAutoUpdate] = useState<Record<string, boolean>>({});
  useEffect(() => setPendingAutoUpdate({}), [packagesState]);
  const setAutoUpdate = useCallback(
    async (pkg: AppPackage, autoUpdate: boolean) => {
      setPendingAutoUpdate((pending) => ({ ...pending, [pkg.name]: autoUpdate }));
      try {
        await packagesClient.setAutoUpdate(pkg, autoUpdate);
        reloadPackages();
      } catch (error) {
        setPendingAutoUpdate(({ [pkg.name]: _failed, ...pending }) => pending);
        notifications.toasts.addDanger({
          title: i18n.translate('xpack.customApp.apps.autoUpdateError', {
            defaultMessage: 'Auto-update could not be changed',
          }),
          text: toMessage(error),
        });
      }
    },
    [notifications, packagesClient, reloadPackages]
  );

  const showTab = (next: Tab) =>
    history.push({ search: next === 'installed' ? '' : `?tab=${next}` });

  useEffect(() => {
    chrome.setBreadcrumbs([
      {
        text: i18n.translate('xpack.customApp.standalone.breadcrumb', {
          defaultMessage: 'Apps',
        }),
      },
    ]);
  }, [chrome]);

  useEffect(() => {
    let isCurrent = true;
    client
      .find({ page: 1, perPage: MAX_LISTED_APPS })
      .then((list) => isCurrent && setState({ status: 'success', list }))
      .catch((error) => isCurrent && setState({ status: 'error', message: toMessage(error) }));
    return () => {
      isCurrent = false;
    };
  }, [client, reloads]);

  const remove = useCallback(async () => {
    if (!toDelete) return;
    const { id } = toDelete;
    setToDelete(undefined);
    try {
      await client.remove(id);
      onAppsChanged();
      setReloads((count) => count + 1);
    } catch (error) {
      notifications.toasts.addDanger({
        title: i18n.translate('xpack.customApp.standalone.deleteError', {
          defaultMessage: 'The app could not be deleted',
        }),
        text: toMessage(error),
      });
    }
  }, [client, notifications, onAppsChanged, toDelete]);

  // An app the agent makes while this page is open is kept, and opened: asking the agent for one
  // from the list is asking for it to be there, not for a card to save by hand.
  const keepApp = useCallback(
    async ({ title, document }: { title?: string; document: AppDocument }) => {
      const name = (
        title?.trim() ||
        i18n.translate('xpack.customApp.standalone.madeInChatTitle', {
          defaultMessage: 'Custom app',
        })
      ).slice(0, MAX_APP_TITLE_LENGTH);
      try {
        const { id } = await client.create({ ...document, title: name });
        onAppsChanged();
        notifications.toasts.addSuccess(
          i18n.translate('xpack.customApp.standalone.madeInChat', {
            defaultMessage: 'The app "{title}" was created',
            values: { title: name },
          })
        );
        history.push(`/view/${encodeURIComponent(id)}`);
      } catch (error) {
        notifications.toasts.addDanger({
          title: i18n.translate('xpack.customApp.standalone.madeInChatError', {
            defaultMessage: 'The app could not be created',
          }),
          text: i18n.translate('xpack.customApp.standalone.madeInChatErrorText', {
            defaultMessage: '{reason} It is still in the chat, where you can save it.',
            values: { reason: toMessage(error) },
          }),
        });
      }
    },
    [client, history, notifications, onAppsChanged]
  );
  useAppsMadeInChat({ agentBuilder, isEnabled: canSave, onCreated: keepApp });

  const createButton = canSave ? (
    <EuiButton
      fill
      iconType="plus"
      onClick={() => history.push('/create')}
      data-test-subj="customAppCreate"
    >
      {i18n.translate('xpack.customApp.standalone.create', { defaultMessage: 'Create app' })}
    </EuiButton>
  ) : undefined;

  /** A real link, so that it can be opened in another tab; a plain click stays in the app. */
  const renderAppLink = (appId: string, title: string) => {
    const path = `/view/${encodeURIComponent(appId)}`;
    return (
      <EuiLink
        href={history.createHref({ pathname: path })}
        onClick={(event: React.MouseEvent) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          history.push(path);
        }}
      >
        {title}
      </EuiLink>
    );
  };

  const actions: EuiTableActionsColumnType<InstalledRow>['actions'] = [
    {
      name: i18n.translate('xpack.customApp.standalone.open', { defaultMessage: 'Open' }),
      description: i18n.translate('xpack.customApp.standalone.openDescription', {
        defaultMessage: 'Open this app',
      }),
      icon: 'eye',
      type: 'icon',
      available: ({ openAppId }) => openAppId !== undefined,
      onClick: ({ openAppId }) => history.push(`/view/${encodeURIComponent(openAppId!)}`),
      'data-test-subj': 'customAppOpen',
    },
    {
      name: i18n.translate('xpack.customApp.apps.packageSettings', {
        defaultMessage: 'Settings',
      }),
      description: i18n.translate('xpack.customApp.apps.packageSettingsDescription', {
        defaultMessage: 'Open the package in Integrations',
      }),
      icon: 'gear',
      type: 'icon',
      available: ({ pkg }) => pkg !== undefined,
      href: ({ pkg }) => (pkg ? toPackageDetailsHref(http, pkg, 'settings') : ''),
      'data-test-subj': 'customAppPackageSettings',
    },
    ...(canSave
      ? [
          {
            name: i18n.translate('xpack.customApp.standalone.delete', {
              defaultMessage: 'Delete',
            }),
            description: i18n.translate('xpack.customApp.standalone.deleteDescription', {
              defaultMessage: 'Delete this app',
            }),
            icon: 'trash' as const,
            type: 'icon' as const,
            color: 'danger' as const,
            available: ({ app }: InstalledRow) => app !== undefined && !app.managed,
            onClick: ({ app }: InstalledRow) => setToDelete(app),
            'data-test-subj': 'customAppDelete',
          },
        ]
      : []),
  ];

  const columns: Array<EuiBasicTableColumn<InstalledRow>> = [
    {
      field: 'title',
      name: i18n.translate('xpack.customApp.standalone.column.title', { defaultMessage: 'Name' }),
      sortable: true,
      render: (title: string, { pkg, description, titleAppId }: InstalledRow) => (
        <EuiFlexGroup gutterSize="m" alignItems="flexStart" responsive={false}>
          <EuiFlexItem grow={false}>
            {pkg ? (
              <PackageIcon http={http} iconPath={pkg.iconPath} size="l" />
            ) : (
              <EuiIcon type="pencil" size="l" aria-hidden={true} />
            )}
          </EuiFlexItem>
          <EuiFlexItem>
            <EuiText size="s">
              {titleAppId ? (
                renderAppLink(titleAppId, title)
              ) : pkg ? (
                <EuiLink href={toPackageDetailsHref(http, pkg, 'assets')}>{title}</EuiLink>
              ) : (
                <strong>{title}</strong>
              )}
            </EuiText>
            {description && (
              <EuiText size="s" color="subdued">
                <p>{description}</p>
              </EuiText>
            )}
          </EuiFlexItem>
        </EuiFlexGroup>
      ),
    },
    {
      field: 'type',
      name: i18n.translate('xpack.customApp.apps.column.contents', {
        defaultMessage: 'Contents',
      }),
      width: '280px',
      render: (_type: InstalledRow['type'], { pkg, app }: InstalledRow) => (
        <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false} wrap>
          {pkg ? (
            <PackageContentsBadges client={packagesClient} pkg={pkg} />
          ) : (
            <EuiFlexItem grow={false}>
              {app?.managed ? (
                <EuiBadge color="primary" iconType="readOnly">
                  {MANAGED_LABEL}
                </EuiBadge>
              ) : (
                <EuiBadge color="hollow" iconType="pencil">
                  {CUSTOM_LABEL}
                </EuiBadge>
              )}
            </EuiFlexItem>
          )}
        </EuiFlexGroup>
      ),
    },
    {
      name: i18n.translate('xpack.customApp.apps.column.version', { defaultMessage: 'Version' }),
      width: '100px',
      render: ({ pkg }: InstalledRow) =>
        pkg?.installedVersion ? (
          <EuiText size="s" color="subdued">{`v${pkg.installedVersion}`}</EuiText>
        ) : null,
    },
    {
      name: (
        <>
          {AUTO_UPDATE_LABEL}{' '}
          <EuiIconTip content={AUTO_UPDATE_TOOLTIP} type="question" size="s" color="subdued" />
        </>
      ),
      width: '120px',
      render: ({ pkg }: InstalledRow) =>
        pkg ? (
          <EuiSwitch
            compressed
            showLabel={false}
            label={AUTO_UPDATE_LABEL}
            checked={pendingAutoUpdate[pkg.name] ?? pkg.autoUpdate}
            disabled={!canInstallPackages}
            onChange={(event) => setAutoUpdate(pkg, event.target.checked)}
            data-test-subj="customAppAutoUpdate"
          />
        ) : null,
    },
    {
      name: i18n.translate('xpack.customApp.standalone.column.actions', {
        defaultMessage: 'Actions',
      }),
      width: '100px',
      actions,
    },
  ];

  const isLoading = state.status === 'loading' || packagesState.status === 'loading';
  // Until Fleet has listed the packages, a package's apps would be listed one by one.
  const rows =
    state.status === 'success' && packagesState.status !== 'loading'
      ? toRows(state.list.apps, packages)
      : [];
  const isEmpty = !isLoading && state.status === 'success' && rows.length === 0;

  const browseButton = (
    <EuiButton iconType="package" onClick={() => showTab('browse')}>
      {i18n.translate('xpack.customApp.apps.browseApps', { defaultMessage: 'Browse apps' })}
    </EuiButton>
  );

  const searchFilters: SearchFilterConfig[] = [
    {
      type: 'field_value_toggle',
      field: 'type',
      value: 'custom',
      name: CUSTOM_LABEL,
    },
  ];

  const installed = isEmpty ? (
    <EuiEmptyPrompt
      iconType="package"
      title={
        <h2>
          {i18n.translate('xpack.customApp.standalone.emptyTitle', {
            defaultMessage: 'No apps yet',
          })}
        </h2>
      }
      body={
        <p>
          {i18n.translate('xpack.customApp.standalone.emptyBody', {
            defaultMessage:
              'Install an app, create one here, or describe one to the AI assistant and save it.',
          })}
        </p>
      }
      actions={[browseButton, ...(createButton ? [createButton] : [])]}
    />
  ) : (
    state.status !== 'error' && (
      <EuiInMemoryTable<InstalledRow>
        tableCaption={i18n.translate('xpack.customApp.apps.installedCaption', {
          defaultMessage: 'Installed apps',
        })}
        items={rows}
        itemId="id"
        columns={columns}
        loading={isLoading}
        noItemsMessage={
          isLoading
            ? i18n.translate('xpack.customApp.apps.loadingApps', {
                defaultMessage: 'Loading apps',
              })
            : i18n.translate('xpack.customApp.standalone.noMatches', {
                defaultMessage: 'No apps match your search',
              })
        }
        search={{
          box: {
            incremental: true,
            placeholder: i18n.translate('xpack.customApp.standalone.searchPlaceholder', {
              defaultMessage: 'Search apps',
            }),
            'aria-label': i18n.translate('xpack.customApp.standalone.searchLabel', {
              defaultMessage: 'Search apps',
            }),
            'data-test-subj': 'customAppSearch',
          },
          filters: searchFilters,
        }}
        // Words typed are matched against what a row shows, and not its id or type.
        executeQueryOptions={{ defaultFields: ['title', 'description'] }}
        sorting={{ sort: { field: 'title', direction: 'asc' } }}
        pagination={{ initialPageSize: 20, pageSizeOptions: [10, 20, 50] }}
        data-test-subj="customAppInstalledTable"
      />
    )
  );

  /** What the Browse and Updates tabs show once Fleet has listed the packages. */
  const withPackages = (render: (appPackages: AppPackage[]) => React.ReactNode) =>
    packagesState.status === 'loading' ? (
      <LoadingPrompt
        title={i18n.translate('xpack.customApp.apps.loadingPackages', {
          defaultMessage: 'Loading app packages',
        })}
      />
    ) : packagesState.status === 'error' ? (
      <KbnDangerCallout
        size="s"
        announceOnMount={false}
        title={i18n.translate('xpack.customApp.apps.packagesError', {
          defaultMessage: 'The app packages could not be loaded',
        })}
        text={<p>{packagesState.message}</p>}
      />
    ) : (
      render(packagesState.packages)
    );

  const tabs = [
    {
      id: 'installed' as const,
      label: i18n.translate('xpack.customApp.apps.tab.installed', {
        defaultMessage: 'Installed',
      }),
    },
    {
      id: 'browse' as const,
      label: i18n.translate('xpack.customApp.apps.tab.browse', { defaultMessage: 'Browse' }),
    },
    {
      id: 'updates' as const,
      label: i18n.translate('xpack.customApp.apps.tab.updates', { defaultMessage: 'Updates' }),
      append:
        updates.length > 0 ? <EuiNotificationBadge>{updates.length}</EuiNotificationBadge> : null,
    },
  ];

  return (
    <EuiPageTemplate offset={0} restrictWidth={false} data-test-subj="customAppListPage">
      <EuiPageTemplate.Header
        pageTitle={i18n.translate('xpack.customApp.standalone.title', {
          defaultMessage: 'Apps',
        })}
        description={i18n.translate('xpack.customApp.standalone.description', {
          defaultMessage:
            'Apps extend Kibana with UI, workflows, skills and connector types, installed as packages. Create your own or install one.',
        })}
        rightSideItems={createButton ? [createButton] : []}
        tabs={tabs.map(({ id, label, append }) => ({
          label,
          append,
          isSelected: tab === id,
          onClick: () => showTab(id),
          'data-test-subj': `customAppTab-${id}`,
        }))}
      />
      <EuiPageTemplate.Section>
        {tab === 'installed' && (
          <>
            {state.status === 'error' && (
              <KbnDangerCallout
                size="s"
                announceOnMount={false}
                title={i18n.translate('xpack.customApp.standalone.listError', {
                  defaultMessage: 'The apps could not be loaded',
                })}
                text={<p>{state.message}</p>}
              />
            )}
            {installed}
          </>
        )}
        {tab === 'browse' &&
          withPackages((appPackages) => (
            <BrowseTab
              packages={appPackages}
              client={packagesClient}
              http={http}
              notifications={notifications}
              canInstall={canInstallPackages}
              onInstalled={onPackagesChanged}
            />
          ))}
        {tab === 'updates' &&
          withPackages((appPackages) => (
            <UpdatesTab
              packages={appPackages.filter(({ hasUpdate }) => hasUpdate)}
              client={packagesClient}
              http={http}
              notifications={notifications}
              canInstall={canInstallPackages}
              onUpdated={onPackagesChanged}
            />
          ))}
      </EuiPageTemplate.Section>

      {toDelete && (
        <EuiConfirmModal
          aria-labelledby={deleteTitleId}
          titleProps={{ id: deleteTitleId }}
          title={i18n.translate('xpack.customApp.standalone.deleteTitle', {
            defaultMessage: 'Delete "{title}"?',
            values: { title: toDelete.title },
          })}
          onCancel={() => setToDelete(undefined)}
          onConfirm={remove}
          cancelButtonText={i18n.translate('xpack.customApp.standalone.deleteCancel', {
            defaultMessage: 'Cancel',
          })}
          confirmButtonText={i18n.translate('xpack.customApp.standalone.deleteConfirm', {
            defaultMessage: 'Delete',
          })}
          buttonColor="danger"
        >
          <p>
            {i18n.translate('xpack.customApp.standalone.deleteBody', {
              defaultMessage:
                'The app is deleted for everyone. Dashboards that use it by reference will no longer show it.',
            })}
          </p>
        </EuiConfirmModal>
      )}
    </EuiPageTemplate>
  );
};
