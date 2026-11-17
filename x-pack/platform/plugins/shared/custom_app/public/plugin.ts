/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { BehaviorSubject, map } from 'rxjs';
import type { Observable } from 'rxjs';
import { DEFAULT_APP_CATEGORIES } from '@kbn/core/public';
import type { AppUpdater, CoreSetup, CoreStart, Plugin } from '@kbn/core/public';
import type { NodeDefinition } from '@kbn/core-chrome-browser';
import type { AgentBuilderPluginStart } from '@kbn/agent-builder-browser';
import type { DataPublicPluginStart } from '@kbn/data-plugin/public';
import type { DataViewsPublicPluginStart } from '@kbn/data-views-plugin/public';
import type { SharePluginStart } from '@kbn/share-plugin/public';
import { i18n } from '@kbn/i18n';
import type { EmbeddableSetup, EmbeddableStart } from '@kbn/embeddable-plugin/public';
import type { IsomerPluginSetup, IsomerPluginStart } from '@kbn/isomer-plugin/public';
import type { UiActionsStart } from '@kbn/ui-actions-plugin/public';
import { ADD_PANEL_TRIGGER, ON_OPEN_PANEL_MENU } from '@kbn/ui-actions-plugin/common/trigger_ids';
import type { EmbeddableApiContext } from '@kbn/presentation-publishing';
import { CUSTOM_APP_EMBEDDABLE_TYPE } from '@kbn/custom-app-common';
import { CUSTOM_APP_CONTEXT_ATTACHMENT_TYPE } from '../common/app_context_attachment';
import type { CustomAppByReferenceState } from '../server';
import {
  ADD_CUSTOM_APP_ACTION_ID,
  CUSTOM_APP_APPLICATION_ID,
  CUSTOM_APP_SAVED_OBJECT_TYPE,
  OPEN_CUSTOM_APP_ACTION_ID,
  VIEW_CUSTOM_APP_SOURCE_ACTION_ID,
} from '../common/constants';
import { customAppContextAttachmentUiDefinition } from './attachment_types/custom_app_context';
import { setServices } from './services';
import { createSavedAppsClient } from './application/saved_apps_client';
import { APPS_TITLE, createNavApps, toDeepLinks, toNavItems } from './nav_apps';

interface SetupDeps {
  embeddable: EmbeddableSetup;
  isomer: IsomerPluginSetup;
}

interface StartDeps {
  data: DataPublicPluginStart;
  dataViews: DataViewsPublicPluginStart;
  embeddable: EmbeddableStart;
  isomer: IsomerPluginStart;
  uiActions: UiActionsStart;
  agentBuilder?: AgentBuilderPluginStart;
  share?: SharePluginStart;
}

let packPrimitives: Promise<void> | undefined;

/**
 * Registers the primitives of every pack, those of other plugins too, which documents are checked
 * against, after the built-in ones so those keep their own manifests. Once: the runtime is the
 * same. A runtime that fails to load is shown where the app is.
 */
const loadPackPrimitives = (isomer: IsomerPluginStart): Promise<void> => {
  packPrimitives ??= Promise.all([
    import('../common/capabilities/manifests'),
    isomer.getRuntime(),
  ]).then(
    ([{ registerBuiltinCapabilities, registerPackPrimitives }, { primitives }]) => {
      registerBuiltinCapabilities();
      registerPackPrimitives(primitives);
    },
    () => {}
  );
  return packPrimitives;
};

export interface CustomAppPublicStart {
  /** The installed apps that asked to be in the side navigation, as nodes of a solution's tree. */
  navItems$: Observable<NodeDefinition[]>;
}

export class CustomAppPlugin implements Plugin<void, CustomAppPublicStart, SetupDeps, StartDeps> {
  /** Publishes one deep link per app in the side navigation, once start has read the list. */
  private readonly appUpdater$ = new BehaviorSubject<AppUpdater>(() => undefined);
  private stopNavApps?: () => void;
  private refreshNavApps: () => void = () => {};

  setup(core: CoreSetup<StartDeps>, { embeddable, isomer }: SetupDeps) {
    core.application.register({
      id: CUSTOM_APP_APPLICATION_ID,
      title: APPS_TITLE,
      euiIconType: 'apps',
      category: DEFAULT_APP_CATEGORIES.kibana,
      order: 9050,
      // In the side navigation, which takes people to the Apps page, and in search. A solution's
      // tree lists it as the parent of the installed apps (`navItems$`).
      visibleIn: ['classicSideNav', 'projectSideNav', 'globalSearch'],
      updater$: this.appUpdater$,
      mount: async (params) => {
        const [coreStart, { isomer: isomerStart }] = await core.getStartServices();
        await loadPackPrimitives(isomerStart);
        const { renderApp } = await import('./application/mount');
        // Saving or deleting an app changes what the side navigation lists.
        return renderApp(coreStart, params, () => this.refreshNavApps());
      },
    });

    embeddable.registerEmbeddablePublicDefinition(CUSTOM_APP_EMBEDDABLE_TYPE, async () => {
      const [, { isomer: isomerStart }] = await core.getStartServices();
      await loadPackPrimitives(isomerStart);
      const { customAppEmbeddableFactory } = await import('./async_services');
      return customAppEmbeddableFactory;
    });

    // Apps saved to the library can be added to a dashboard from its "Add from library" flyout.
    embeddable.registerAddFromLibraryType({
      onAdd: async (container, savedObject) => {
        container.addNewPanel<CustomAppByReferenceState>(
          {
            panelType: CUSTOM_APP_EMBEDDABLE_TYPE,
            serializedState: { ref_id: savedObject.id },
          },
          { displaySuccessMessage: true }
        );
      },
      savedObjectType: CUSTOM_APP_SAVED_OBJECT_TYPE,
      savedObjectName: i18n.translate('xpack.customApp.library.name', {
        defaultMessage: 'Custom app',
      }),
      getIconForSavedObject: () => 'apps',
    });

    isomer.registerPack(() => import('./pack').then(({ browserAppPack }) => browserAppPack));
  }

  start(
    core: CoreStart,
    { data, dataViews, embeddable, isomer, uiActions, agentBuilder, share }: StartDeps
  ): CustomAppPublicStart {
    setServices(core, data.search.search, embeddable, dataViews, isomer, agentBuilder, share);

    uiActions.registerActionAsync<EmbeddableApiContext>(ADD_CUSTOM_APP_ACTION_ID, async () => {
      const { getAddCustomAppAction } = await import('./actions/add_custom_app_action');
      return getAddCustomAppAction();
    });
    uiActions.attachAction(ADD_PANEL_TRIGGER, ADD_CUSTOM_APP_ACTION_ID);

    uiActions.registerActionAsync<EmbeddableApiContext>(
      VIEW_CUSTOM_APP_SOURCE_ACTION_ID,
      async () => {
        const { getViewSourceAction } = await import('./actions/view_source_action');
        return getViewSourceAction();
      }
    );
    uiActions.attachAction(ON_OPEN_PANEL_MENU, VIEW_CUSTOM_APP_SOURCE_ACTION_ID);

    uiActions.registerActionAsync<EmbeddableApiContext>(OPEN_CUSTOM_APP_ACTION_ID, async () => {
      const { getOpenAppAction } = await import('./actions/open_app_action');
      return getOpenAppAction();
    });
    uiActions.attachAction(ON_OPEN_PANEL_MENU, OPEN_CUSTOM_APP_ACTION_ID);

    if (agentBuilder) {
      agentBuilder.attachments.addAttachmentType(
        CUSTOM_APP_CONTEXT_ATTACHMENT_TYPE,
        customAppContextAttachmentUiDefinition
      );
    }

    return this.startNavApps(core);
  }

  stop() {
    this.stopNavApps?.();
  }

  private startNavApps(core: CoreStart): CustomAppPublicStart {
    // Someone who cannot read apps gets no list, and no request that would fail.
    if (core.application.capabilities.customApp?.show !== true) {
      return { navItems$: new BehaviorSubject<NodeDefinition[]>([]) };
    }

    const navApps = createNavApps({
      application: core.application,
      client: createSavedAppsClient(core.http),
    });
    this.stopNavApps = navApps.stop;
    this.refreshNavApps = navApps.refresh;

    navApps.apps$.subscribe((apps) => {
      const deepLinks = toDeepLinks(apps);
      this.appUpdater$.next(() => ({ deepLinks }));
    });

    return { navItems$: navApps.apps$.pipe(map(toNavItems)) };
  }
}
