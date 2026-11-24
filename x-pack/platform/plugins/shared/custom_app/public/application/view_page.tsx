/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHistory, useParams } from 'react-router-dom';
import isEqual from 'lodash/isEqual';
import { EuiConfirmModal, EuiLoadingSpinner, EuiPageTemplate } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import { AppHeader, type AppHeaderBadge, type AppHeaderMenu } from '@kbn/app-header';
import { KbnDangerCallout } from '@kbn/ui-callout';
import {
  appDocumentSchema,
  CUSTOM_APP_EMBEDDABLE_TYPE,
  isEmptyDocument,
  type AppDocument,
} from '@kbn/custom-app-common';
import { SavedObjectSaveModalDashboard } from '@kbn/presentation-util-plugin/public';
import { EmptyApp } from '../components/empty_app';
import { LiveApp } from '../components/live_app';
import { usePackageUpgraded, type PackageUpgradedEvent } from '../data/use_live_refresh';
import { createDefaultDocument, createEmptyDocument } from '../default_document';
import { useChatWithPage } from './use_chat_with_page';
import { MANAGED_LABEL, ManagedBadge } from './managed_badge';
import { useListBack, useListBreadcrumb } from './list_breadcrumb';
import { useUnsavedChangesGuard } from './use_unsaved_changes_guard';
import type { AppServices } from './app';
import type { SavedApp } from './saved_apps_client';

/** The width of an app that asks for the width of a page: the Nightshift page's, with the frame's padding. */
const PAGE_WIDTH = '1032px';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string; isNotFound: boolean }
  /** Stored, but not an app this build can show. */
  | { status: 'invalid'; app: SavedApp; problems: string[] }
  | { status: 'ready'; app: SavedApp; document: AppDocument };

const toMessage = (error: unknown): string =>
  (error as { body?: { message?: string } })?.body?.message ??
  (error instanceof Error ? error.message : String(error));

const toViewState = (app: SavedApp): ViewState => {
  const parsed = appDocumentSchema.safeParse(app);
  return parsed.success
    ? { status: 'ready', app, document: parsed.data }
    : { status: 'invalid', app, problems: parsed.error.issues.map(({ message }) => message) };
};

export const ViewPage = ({
  client,
  onAppsChanged,
  chrome,
  notifications,
  canSave,
  agentBuilder,
  onAppLeave,
  stateTransfer,
  canWriteDashboards,
  http,
}: AppServices) => {
  const { id } = useParams<{ id: string }>();
  const history = useHistory();
  const discardTitleId = useId();
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const [isSaving, setIsSaving] = useState(false);
  /** What the agent changed and is not saved yet. Absent when the page shows what is saved. */
  const [draft, setDraft] = useState<AppDocument>();
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [isAddingToDashboard, setIsAddingToDashboard] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    setState({ status: 'loading' });
    client
      .get(id)
      .then((app) => isCurrent && setState(toViewState(app)))
      .catch((error) => {
        if (!isCurrent) return;
        setState({
          status: 'error',
          message: toMessage(error),
          isNotFound: (error as { body?: { statusCode?: number } })?.body?.statusCode === 404,
        });
      });
    return () => {
      isCurrent = false;
    };
  }, [client, id]);

  // Fleet upgraded the package that installed the app: the app is read again, as the new version
  // may have changed it. It is not shown as loading, so that the app stays as it is seen.
  const appPackageName =
    state.status === 'ready' || state.status === 'invalid' ? state.app.package?.name : undefined;
  const packageNameRef = useRef(appPackageName);
  packageNameRef.current = appPackageName;
  const onPackageUpgraded = useCallback(
    ({ name }: PackageUpgradedEvent) => {
      if (!packageNameRef.current || name !== packageNameRef.current) return;
      client
        .get(id)
        .then((app) => setState(toViewState(app)))
        // The app stays as it was, until the page is loaded again.
        .catch(() => {});
    },
    [client, id]
  );
  usePackageUpgraded(http, onPackageUpgraded);

  const title =
    state.status === 'ready' || state.status === 'invalid' ? state.app.title : undefined;
  const listBack = useListBack();
  const listBreadcrumb = useListBreadcrumb();
  const breadcrumbs = useMemo(
    () => [listBreadcrumb, ...(title ? [{ text: title }] : [])],
    [listBreadcrumb, title]
  );
  useEffect(() => {
    chrome.setBreadcrumbs(breadcrumbs);
  }, [chrome, breadcrumbs]);

  useUnsavedChangesGuard(draft !== undefined, onAppLeave);

  const savedDocument = state.status === 'ready' ? state.document : undefined;
  const shownDocument = useMemo(
    () => draft ?? savedDocument ?? createEmptyDocument(),
    [draft, savedDocument]
  );
  // What the agent makes comes back here, as a change that is not saved yet.
  const describe = useChatWithPage({
    agentBuilder,
    getDocument: useCallback(
      () => draft ?? savedDocument ?? createEmptyDocument(),
      [draft, savedDocument]
    ),
    onDocument: useCallback(
      (document: AppDocument) => setDraft(isEqual(document, savedDocument) ? undefined : document),
      [savedDocument]
    ),
  });

  const save = useCallback(
    async (details: { title: string; description?: string }, document: AppDocument) => {
      setIsSaving(true);
      try {
        const { title: _title, description: _description, ...rest } = document;
        const next: AppDocument = { ...rest, ...details };
        const saved = await client.update(id, next);
        onAppsChanged();
        // Saving the document saves the draft; saving only the details leaves a draft as it is.
        setState({ status: 'ready', app: saved, document: next });
        return true;
      } catch (error) {
        notifications.toasts.addDanger({
          title: i18n.translate('xpack.customApp.standalone.saveError', {
            defaultMessage: 'The app could not be saved',
          }),
          text: toMessage(error),
        });
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [client, id, notifications, onAppsChanged]
  );

  if (state.status === 'loading') {
    return (
      <EuiPageTemplate offset={0} restrictWidth={false}>
        <EuiPageTemplate.Section grow>
          <EuiLoadingSpinner size="xl" />
        </EuiPageTemplate.Section>
      </EuiPageTemplate>
    );
  }

  if (state.status === 'error') {
    return (
      <EuiPageTemplate offset={0} restrictWidth={false}>
        <EuiPageTemplate.Section>
          <KbnDangerCallout
            size="s"
            announceOnMount={false}
            title={
              state.isNotFound
                ? i18n.translate('xpack.customApp.standalone.notFound', {
                    defaultMessage: 'This app does not exist, or you cannot see it',
                  })
                : i18n.translate('xpack.customApp.standalone.loadError', {
                    defaultMessage: 'The app could not be loaded',
                  })
            }
            actionProps={{
              primary: {
                children: i18n.translate('xpack.customApp.standalone.backToList', {
                  defaultMessage: 'Back to the list',
                }),
                onClick: () => history.push('/'),
              },
            }}
          >
            <p>{state.message}</p>
          </KbnDangerCallout>
        </EuiPageTemplate.Section>
      </EuiPageTemplate>
    );
  }

  const { app } = state;
  const hasDraft = draft !== undefined;
  // A package's app is changed by its package, so it is cloned to be customized.
  const canEdit = canSave && !app.managed;

  const saveDraft = async () => {
    if (state.status !== 'ready' || !draft) return;
    if (await save({ title: app.title, description: app.description }, draft)) {
      setDraft(undefined);
    }
  };

  const addToDashboardTooltip = !canWriteDashboards
    ? i18n.translate('xpack.customApp.standalone.noDashboardAccess', {
        defaultMessage: 'You need dashboard write permissions to add an app to a dashboard.',
      })
    : hasDraft
    ? i18n.translate('xpack.customApp.standalone.saveFirst', {
        defaultMessage: 'Save your changes first: the dashboard shows the saved app.',
      })
    : undefined;

  const addToDashboard = async ({
    dashboardId,
    newTitle,
    newDescription,
  }: {
    dashboardId: string | null;
    newTitle: string;
    newDescription: string;
  }) => {
    setIsAddingToDashboard(false);
    // A link to the saved app, so that the dashboard follows it. The panel is given a title only if
    // it was changed in the modal, as an app that is called what it is called needs none.
    await stateTransfer.navigateToWithEmbeddablePackages('dashboards', {
      state: [
        {
          type: CUSTOM_APP_EMBEDDABLE_TYPE,
          serializedState: {
            ref_id: app.id,
            ...(newTitle && newTitle !== app.title ? { title: newTitle } : {}),
            ...(newDescription && newDescription !== app.description
              ? { description: newDescription }
              : {}),
          },
        },
      ],
      path: dashboardId && dashboardId !== 'new' ? `#/view/${dashboardId}` : '#/create',
    });
  };

  const clone = async () => {
    if (state.status !== 'ready') return;
    setIsSaving(true);
    // Workflow names resolve in the package that installed the app, which the clone is not
    const packageName = app.package?.name;
    const document: AppDocument = JSON.parse(JSON.stringify(state.document), (key, value) =>
      packageName && key === 'workflow' && typeof value === 'string' && !value.includes(':')
        ? `${packageName}:${value}`
        : value
    );
    try {
      const { id: cloneId } = await client.create({
        ...document,
        title: i18n.translate('xpack.customApp.standalone.cloneTitle', {
          defaultMessage: '{title} (copy)',
          values: { title: app.title },
        }),
        showInNav: false,
      });
      onAppsChanged();
      history.push(`/view/${encodeURIComponent(cloneId)}`);
    } catch (error) {
      notifications.toasts.addDanger({
        title: i18n.translate('xpack.customApp.standalone.cloneError', {
          defaultMessage: 'The app could not be cloned',
        }),
        text: toMessage(error),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const canRefine =
    canEdit && describe && state.status === 'ready' && !isEmptyDocument(draft ?? state.document);

  const menu: AppHeaderMenu = {
    // What the page asks for next: to save what was changed, or else to change it.
    primaryActionItem: hasDraft
      ? {
          id: 'save',
          label: i18n.translate('xpack.customApp.standalone.save', { defaultMessage: 'Save' }),
          iconType: 'save',
          isLoading: isSaving,
          testId: 'customAppSave',
          run: saveDraft,
        }
      : undefined,
    items: [
      ...(canRefine
        ? [
            {
              id: 'refine',
              order: 2,
              label: i18n.translate('xpack.customApp.standalone.refine', {
                defaultMessage: 'Refine with AI',
              }),
              iconType: 'sparkles',
              testId: 'customAppRefineWithAi',
              run: () =>
                describe(
                  i18n.translate('xpack.customApp.standalone.refinePrompt', {
                    defaultMessage: 'Change this app so that ',
                  })
                ),
            },
          ]
        : []),
      // A package's app is a page of its own, which is not offered as a dashboard panel.
      ...(state.status === 'ready' && !app.managed && !isEmptyDocument(state.document)
        ? [
            {
              id: 'addToDashboard',
              order: 3,
              label: i18n.translate('xpack.customApp.standalone.addToDashboard', {
                defaultMessage: 'Add to dashboard',
              }),
              iconType: 'dashboardApp',
              disableButton: !canWriteDashboards || hasDraft,
              tooltipContent: addToDashboardTooltip,
              testId: 'customAppAddToDashboard',
              run: () => setIsAddingToDashboard(true),
            },
          ]
        : []),
      ...(hasDraft
        ? [
            {
              id: 'discard',
              order: 5,
              overflow: true as const,
              isDestructive: true,
              label: i18n.translate('xpack.customApp.standalone.discard', {
                defaultMessage: 'Discard changes',
              }),
              iconType: 'trash',
              disableButton: isSaving,
              testId: 'customAppDiscard',
              run: () => setIsDiscarding(true),
            },
          ]
        : []),
    ],
  };

  const managedBadge: AppHeaderBadge = {
    label: MANAGED_LABEL,
    renderCustomBadge: () => (
      <ManagedBadge
        packageName={app.package?.name ?? ''}
        onClone={canSave && state.status === 'ready' ? clone : undefined}
        isCloning={isSaving}
      />
    ),
  };

  const badges: AppHeaderBadge[] = [
    ...(app.managed ? [managedBadge] : []),
    ...(hasDraft
      ? [
          {
            label: i18n.translate('xpack.customApp.standalone.unsaved', {
              defaultMessage: 'Unsaved',
            }),
            color: 'warning',
          } as const,
        ]
      : []),
  ];

  // The header does not ask to save a name that is empty or the same.
  const renameApp = async (name: string): Promise<string | void> => {
    // A draft stays as it is: only the name is saved.
    if (
      state.status === 'ready' &&
      (await save({ title: name, description: app.description }, state.document))
    ) {
      return;
    }
    return i18n.translate('xpack.customApp.standalone.renameError', {
      defaultMessage: 'The name could not be saved.',
    });
  };

  return (
    <EuiPageTemplate offset={0} restrictWidth={false} data-test-subj="customAppViewPage">
      <AppHeader
        back={listBack}
        title={
          canEdit && state.status === 'ready'
            ? {
                text: app.title,
                onSave: renameApp,
                ariaLabel: i18n.translate('xpack.customApp.standalone.renameAria', {
                  defaultMessage: 'Name of the app',
                }),
              }
            : app.title
        }
        // A package's app says what it is on the page itself.
        description={app.managed ? undefined : app.description}
        badges={badges.length > 0 ? badges : undefined}
        menu={menu}
      />
      <EuiPageTemplate.Section restrictWidth={shownDocument.width === 'page' ? PAGE_WIDTH : false}>
        {state.status === 'invalid' ? (
          <KbnDangerCallout
            size="s"
            announceOnMount={false}
            title={i18n.translate('xpack.customApp.standalone.invalidTitle', {
              defaultMessage: 'This app cannot be shown',
            })}
          >
            <ul>
              {state.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </KbnDangerCallout>
        ) : isEmptyDocument(draft ?? state.document) ? (
          <EmptyApp
            canEdit={canEdit}
            onDescribe={
              describe
                ? () =>
                    describe(
                      i18n.translate('xpack.customApp.standalone.describePrompt', {
                        defaultMessage: 'Create a custom app that ',
                      })
                    )
                : undefined
            }
            // The example is the app itself, which can be saved as it is.
            onUseExample={() => setDraft(createDefaultDocument())}
          />
        ) : (
          <LiveApp
            document={shownDocument}
            appId={app.id}
            workflows={app.workflows}
            packageName={app.managed ? app.package?.name : undefined}
          />
        )}
      </EuiPageTemplate.Section>

      {isAddingToDashboard && (
        <SavedObjectSaveModalDashboard
          objectType={i18n.translate('xpack.customApp.standalone.objectType', {
            defaultMessage: 'Custom app',
          })}
          documentInfo={{ title: app.title, description: app.description }}
          canSaveByReference={false}
          onClose={() => setIsAddingToDashboard(false)}
          onSave={addToDashboard}
        />
      )}
      {isDiscarding && (
        <EuiConfirmModal
          aria-labelledby={discardTitleId}
          titleProps={{ id: discardTitleId }}
          title={i18n.translate('xpack.customApp.standalone.discardTitle', {
            defaultMessage: 'Discard your changes?',
          })}
          onCancel={() => setIsDiscarding(false)}
          onConfirm={() => {
            setDraft(undefined);
            setIsDiscarding(false);
          }}
          cancelButtonText={i18n.translate('xpack.customApp.standalone.discardCancel', {
            defaultMessage: 'Keep editing',
          })}
          confirmButtonText={i18n.translate('xpack.customApp.standalone.discardConfirm', {
            defaultMessage: 'Discard changes',
          })}
          buttonColor="danger"
        >
          <p>
            {i18n.translate('xpack.customApp.standalone.discardBody', {
              defaultMessage: 'The app goes back to how it was last saved.',
            })}
          </p>
        </EuiConfirmModal>
      )}
    </EuiPageTemplate>
  );
};
