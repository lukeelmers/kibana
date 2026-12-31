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
 * browser.notifications@1. Being implemented as `notifications@1` (`success`, `warning`,
 * `danger` with string title and text). Toasts with a `MountPoint` body are not offered: a toast
 * body is text, or markdown in 1.1. `addError` takes an error as data.
 *
 * Toast calls are fire and forget today (synchronous, return a Toast handle). Here they return a
 * promise of the toast id; callers that ignore the result need no change beyond the import.
 */

export interface ToastWire {
  title: string;
  text?: string;
  /** Milliseconds before the toast hides. */
  toastLifeTimeMs?: number;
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
  success(params: ToastWire): Promise<{ toastId: string }>;
  /** Replaces `core.start.notifications.toasts.addWarning` (41 plugins). */
  warning(params: ToastWire): Promise<{ toastId: string }>;
  /** Replaces `core.start.notifications.toasts.addDanger` (62 plugins). */
  danger(params: ToastWire): Promise<{ toastId: string }>;
  /** Replaces `core.start.notifications.toasts.addInfo` (15 plugins). 1.1. */
  info(params: ToastWire): Promise<{ toastId: string }>;
  /** Replaces `core.start.notifications.toasts.addError` (65 plugins). 1.1. */
  error(params: ErrorToastWire): Promise<{ toastId: string }>;
  /** Replaces `core.start.notifications.toasts.remove` (15 plugins). 1.1. */
  remove(params: { toastId: string }): Promise<void>;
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
});

export const BROWSER_NOTIFICATIONS_MODULE = defineModule<BrowserNotificationsHostCalls, None, None>(
  {
    name: 'browser.notifications',
    side: 'browser',
    version: '1.0',
    status: 'being_implemented',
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
        how: 'Mount context flag (1.1).',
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
