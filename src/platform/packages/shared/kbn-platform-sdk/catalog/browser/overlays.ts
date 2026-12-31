/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import type { LiveReactNode } from './live';
import { defineModule } from '../types';

/**
 * browser.overlays@1 (redesign)
 *
 * `openModal`, `openFlyout` and `openConfirm` take a `MountPoint` (a function that renders into an
 * element the host provides) and return an `OverlayRef` object with `close()` and `onClose`.
 *
 * Redesign: confirms are data (title, body text, button labels) and resolve with the user's
 * choice; this covers `openConfirm` (19 plugins) with no live object. Modals and flyouts keep a
 * live React node, rendered by the host through the same path as `rendering.render`, and return an
 * overlay id; closing is a host call. Plugins that already render flyouts inline with EUI (most new
 * code) need nothing.
 */

export interface BrowserOverlaysHostCalls {
  /**
   * A confirm dialog as data. Resolves `true` when confirmed.
   *
   * Replaces `core.start.overlays.openConfirm` (19 plugins).
   */
  confirm(params: {
    title?: string;
    message: string;
    confirmButtonText?: string;
    cancelButtonText?: string;
    buttonColor?: 'primary' | 'danger' | 'warning';
  }): Promise<{ confirmed: boolean }>;
  /** Closes a modal or flyout opened with `open`. */
  close(params: { overlayId: string }): Promise<void>;
}

export interface BrowserOverlaysLive {
  /**
   * Opens a modal or flyout with a React body rendered in Kibana's providers.
   *
   * Replaces `core.start.overlays.openModal` (23 plugins) and `core.start.overlays.openFlyout`
   * (15 plugins).
   */
  open(params: {
    kind: 'modal' | 'flyout';
    node: LiveReactNode;
    size?: 's' | 'm' | 'l';
    onClose?: () => void;
  }): { overlayId: string };
}

export const BROWSER_OVERLAYS_MODULE = defineModule<
  BrowserOverlaysHostCalls & BrowserOverlaysLive,
  None,
  None
>({
  name: 'browser.overlays',
  side: 'browser',
  version: '1.0',
  status: 'redesign',
  kinds: ['host_calls'],
  owner: '@elastic/appex-sharedux',
  description: 'Confirms as data; modals and flyouts with a live body and an id.',
  contributions: {},
  hostCalls: {
    confirm: {
      summary: 'Confirm dialog as data.',
      replaces: [{ api: 'core.start.overlays.openConfirm', plugins: 19 }],
      since: '1.0',
      scope: 'request',
      redesign: 'overlays',
    },
    close: {
      summary: 'Close an overlay.',
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
    open: {
      summary: 'Open a modal or flyout with a live body.',
      replaces: [
        { api: 'core.start.overlays.openModal', plugins: 23 },
        { api: 'core.start.overlays.openFlyout', plugins: 15 },
      ],
      since: '1.0',
      scope: 'request',
      redesign: 'overlays',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'core.start.overlays.banners.remove',
      plugins: 4,
      reason: 'Global banners are a Kibana concern.',
    },
    { api: 'core.start.overlays.banners.replace', plugins: 3, reason: 'Same.' },
  ],
});
