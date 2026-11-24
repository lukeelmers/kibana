/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { useEffect } from 'react';
import {
  Observable,
  debounceTime,
  defer,
  filter,
  fromEvent,
  merge,
  repeat,
  retry,
  share,
  timer,
} from 'rxjs';
import type { HttpStart } from '@kbn/core/public';
import { httpResponseIntoObservable } from '@kbn/sse-utils-client';
import { REFRESH_EVENTS_API_PATH } from '../../common/constants';

const MAX_RECONNECT_DELAY_MS = 30_000;

/** One request for the events, which is aborted when it is no longer listened to. */
const openStream = (http: HttpStart) =>
  new Observable<unknown>((subscriber) => {
    const controller = new AbortController();
    const subscription = defer(() =>
      http.get(REFRESH_EVENTS_API_PATH, {
        version: '1',
        asResponse: true,
        rawResponse: true,
        // Kept open in the background, so it does not count as the person being active.
        asSystemRequest: true,
        signal: controller.signal,
      })
    )
      .pipe(httpResponseIntoObservable())
      .subscribe(subscriber);
    return () => {
      subscription.unsubscribe();
      controller.abort();
    };
  });

/**
 * One stream for the page, however many apps it shows (several app cards in a chat), as each open
 * stream holds one of the few connections the browser has to Kibana. It is closed when the last
 * app goes away.
 */
let shared: { http: HttpStart; events$: Observable<unknown> } | undefined;

const getEvents$ = (http: HttpStart): Observable<unknown> => {
  if (shared?.http !== http) {
    const events$ = openStream(http).pipe(
      // The stream ends when Kibana restarts or a proxy closes it: it is opened again.
      repeat({ delay: 1000 }),
      retry({
        resetOnSuccess: true,
        delay: (_error, count) => timer(Math.min(1000 * 2 ** count, MAX_RECONNECT_DELAY_MS)),
      }),
      share()
    );
    shared = { http, events$ };
  }
  return shared.events$;
};

/** Sent when Fleet upgraded a package of this space by itself, as its auto-update is on. */
export interface PackageUpgradedEvent {
  type: 'packageUpgraded';
  name: string;
  version: string;
  previousVersion: string;
}

const isPackageUpgraded = (event: unknown): event is PackageUpgradedEvent =>
  (event as { type?: unknown } | undefined)?.type === 'packageUpgraded';

/**
 * Asks the app for its data again when a workflow run ends in this space, as one the app started
 * may have changed what it shows, when a package was upgraded, as it may have changed the app, and
 * when the window gets the focus back, in case an event was missed (the events come from one
 * Kibana node only).
 */
export const useLiveRefresh = (http: HttpStart, refresh: () => void) => {
  useEffect(() => {
    const subscription = merge(getEvents$(http), fromEvent(window, 'focus'))
      .pipe(debounceTime(300))
      .subscribe(() => refresh());
    return () => subscription.unsubscribe();
  }, [http, refresh]);
};

/** Calls `onUpgraded` for each package Fleet upgraded by itself while the page is open. */
export const usePackageUpgraded = (
  http: HttpStart,
  onUpgraded: (event: PackageUpgradedEvent) => void
) => {
  useEffect(() => {
    const subscription = getEvents$(http).pipe(filter(isPackageUpgraded)).subscribe(onUpgraded);
    return () => subscription.unsubscribe();
  }, [http, onUpgraded]);
};
