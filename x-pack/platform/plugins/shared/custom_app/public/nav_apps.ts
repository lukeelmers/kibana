/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { isEqual } from 'lodash';
import type { AppDeepLink, CoreStart } from '@kbn/core/public';
import type { NodeDefinition } from '@kbn/core-chrome-browser';
import { i18n } from '@kbn/i18n';
import type { CustomAppDeepLinkId } from '@kbn/deeplinks-shared';
import {
  BehaviorSubject,
  distinctUntilChanged,
  fromEvent,
  map,
  merge,
  switchMap,
  from,
  catchError,
  EMPTY,
  debounceTime,
  takeUntil,
  Subject,
} from 'rxjs';
import { CUSTOM_APP_APPLICATION_ID } from '../common/constants';
import type { SavedAppListItem, SavedAppsClient } from './application/saved_apps_client';

/** An installed app that asked to be listed in the side navigation. */
export interface NavApp {
  id: string;
  title: string;
  icon?: string;
}

/** As many as a single page of the list returns: enough for a demo, and the browser filters. */
const MAX_LISTED_APPS = 100;

export const toNavApps = (apps: SavedAppListItem[]): NavApp[] =>
  apps
    .filter(({ showInNav }) => showInNav === true)
    .map(({ id, title, icon }) => ({ id, title, ...(icon ? { icon } : {}) }))
    .sort((a, b) => a.title.localeCompare(b.title));

/** One deep link of the standalone application per app, which core turns into a nav link. */
export const toDeepLinks = (apps: NavApp[]): AppDeepLink[] =>
  apps.map(({ id, title }) => ({
    id,
    title,
    path: `/view/${encodeURIComponent(id)}`,
    visibleIn: ['classicSideNav', 'projectSideNav', 'globalSearch'],
  }));

/** The id of the nav link core makes of an app's deep link. */
export const toDeepLinkId = (id: string): CustomAppDeepLinkId =>
  `${CUSTOM_APP_APPLICATION_ID}:${id}`;

/** The title of the Apps page, in the side navigation and as the application's. */
export const APPS_TITLE = i18n.translate('xpack.customApp.nav.appsTitle', {
  defaultMessage: 'Apps',
});

/**
 * What a solution adds to its navigation tree: an "Apps" entry whose panel opens the Apps page and
 * lists each app that asked to be in the navigation. A click on the entry opens the first link of
 * the panel, the Apps page, until another one was used.
 */
export const toNavItems = (apps: NavApp[]): NodeDefinition[] => [
  {
    id: 'customAppPanel',
    title: APPS_TITLE,
    icon: 'apps',
    renderAs: 'panelOpener',
    children: [
      {
        id: 'customAppHome',
        breadcrumbStatus: 'hidden',
        children: [
          {
            link: CUSTOM_APP_APPLICATION_ID,
            title: i18n.translate('xpack.customApp.nav.allApps', { defaultMessage: 'All apps' }),
          },
        ],
      },
      ...(apps.length > 0
        ? [
            {
              id: 'customAppInstalled',
              title: i18n.translate('xpack.customApp.nav.installedApps', {
                defaultMessage: 'Your apps',
              }),
              breadcrumbStatus: 'hidden' as const,
              children: apps.map(({ id }) => ({ link: toDeepLinkId(id) })),
            },
          ]
        : []),
    ],
  },
];

/**
 * Keeps the list of apps in the side navigation. Nothing tells the browser when Fleet installs an
 * app, so the list is read again when the user moves between applications, when the window gets
 * the focus back, and when `refresh` is called.
 */
export const createNavApps = ({
  application,
  client,
}: {
  application: CoreStart['application'];
  client: SavedAppsClient;
}) => {
  const apps$ = new BehaviorSubject<NavApp[]>([]);
  const refresh$ = new Subject<void>();
  const stop$ = new Subject<void>();

  merge(application.currentAppId$, fromEvent(window, 'focus'), refresh$)
    .pipe(
      debounceTime(100),
      switchMap(() =>
        from(client.find({ page: 1, perPage: MAX_LISTED_APPS })).pipe(
          map(({ apps }) => toNavApps(apps)),
          // The navigation keeps what it had: an app that cannot be listed is not worth an error.
          catchError(() => EMPTY)
        )
      ),
      distinctUntilChanged(isEqual),
      takeUntil(stop$)
    )
    .subscribe(apps$);

  return {
    apps$: apps$.asObservable(),
    refresh: () => refresh$.next(),
    stop: () => stop$.next(),
  };
};
