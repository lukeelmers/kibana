/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import { defineModule } from '../types';

/**
 * browser.notifications@1. Implemented as `NotificationsModuleV1` in `@kbn/platform-sdk-browser`:
 * `success`, `warning` and `danger` take `{ title, text? }` and return nothing, as toasts are fire
 * and forget today. Toasts with a `MountPoint` body are not offered: a toast body is text, or
 * markdown in 1.1. The 1.1 additions take errors as data. `remove` needs a toast id, so 1.1 also
 * makes the 1.0 methods return 1. Returning a value where there was none is compatible within a
 * major.
 */

export interface ToastWire {
  title: string;
  text?: string;
}

export interface ErrorToastWire {
  title: string;
  error: { name?: string; message: string; stack?: string };
  toastMessage?: string;
}

export interface BrowserNotificationsHostCalls {
  /**
   * Replaces `core.start.notifications.toasts.addSuccess` (64 plugins) and
   * `core.start.notifications.toasts.add` (11 plugins).
   */
  success(toast: ToastWire): void;
  /** Replaces `core.start.notifications.toasts.addWarning` (41 plugins). */
  warning(toast: ToastWire): void;
  /** Replaces `core.start.notifications.toasts.addDanger` (62 plugins). */
  danger(toast: ToastWire): void;
  /** Proposed 1.1. Replaces `core.start.notifications.toasts.addInfo` (15 plugins). */
  info(toast: ToastWire): void;
  /** Proposed 1.1. Replaces `core.start.notifications.toasts.addError` (65 plugins). */
  error(toast: ErrorToastWire): void;
  /** Proposed 1.1. Replaces `core.start.notifications.toasts.remove` (15 plugins). */
  remove(toastId: string): void;
}

const n = (
  summary: string,
  replaces: Array<{ api: string; plugins: number }>,
  since: '1.0' | '1.1'
) => ({
  summary,
  replaces,
  since,
  scope: 'request' as const,
  ...(since === '1.1' ? { status: 'specified' as const } : {}),
});

export const BROWSER_NOTIFICATIONS_MODULE = defineModule<BrowserNotificationsHostCalls, None, None>(
  {
    name: 'browser.notifications',
    side: 'browser',
    version: '1.0',
    status: 'implemented',
    kinds: ['host_calls'],
    owner: '@elastic/appex-sharedux',
    description: 'Toasts with text bodies and errors as data.',
    contributions: {},
    hostCalls: {
      success: n(
        'Success toast.',
        [
          { api: 'core.start.notifications.toasts.addSuccess', plugins: 64 },
          { api: 'core.start.notifications.toasts.add', plugins: 11 },
        ],
        '1.0'
      ),
      warning: n(
        'Warning toast.',
        [{ api: 'core.start.notifications.toasts.addWarning', plugins: 41 }],
        '1.0'
      ),
      danger: n(
        'Danger toast.',
        [{ api: 'core.start.notifications.toasts.addDanger', plugins: 62 }],
        '1.0'
      ),
      info: n(
        'Info toast.',
        [{ api: 'core.start.notifications.toasts.addInfo', plugins: 15 }],
        '1.1'
      ),
      error: n(
        'Error toast.',
        [{ api: 'core.start.notifications.toasts.addError', plugins: 65 }],
        '1.1'
      ),
      remove: n(
        'Remove a toast.',
        [{ api: 'core.start.notifications.toasts.remove', plugins: 15 }],
        '1.1'
      ),
    },
    callbacks: {},
    permissions: [],
    coveredWithoutOperation: [
      { api: 'core.start.notifications.toasts', plugins: 72, how: 'The module itself.' },
      {
        api: 'core.start.notifications.tours.isEnabled',
        plugins: 14,
        how: 'Proposed 1.1 data member toursEnabled.',
        status: 'specified',
      },
    ],
    omitted: [
      { api: 'core.start.notifications.feedback.isEnabled', plugins: 5, reason: 'Long tail.' },
      {
        api: 'core.start.notifications.showErrorDialog',
        plugins: 3,
        reason: 'Renders a modal with React content; follows the overlays redesign.',
      },
    ],
  }
);
