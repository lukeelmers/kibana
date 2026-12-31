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
 * browser.chrome@1. Being implemented as `chrome@1` (`setBreadcrumbs`, `setDocTitle`). Breadcrumb
 * text is a string (a ReactNode today in a few plugins). `1.1` adds the badge, the help menu links
 * and resetting the title.
 */

export interface BreadcrumbWire {
  text: string;
  href?: string;
}

export interface BrowserChromeHostCalls {
  /**
   * Replaces `core.start.chrome.setBreadcrumbs` (28 plugins).
   */
  setBreadcrumbs(params: { breadcrumbs: BreadcrumbWire[] }): Promise<void>;
  /**
   * Replaces `core.start.chrome.docTitle.change` (61 plugins).
   */
  setDocTitle(params: { title: string | string[] }): Promise<void>;
  /**
   * Replaces `core.start.chrome.docTitle.reset` (32 plugins). 1.1.
   */
  resetDocTitle(params: Record<string, never>): Promise<void>;
  /**
   * Replaces `core.start.chrome.setBadge` (12 plugins). 1.1.
   */
  setBadge(params: {
    badge: { text: string; tooltip: string; iconType?: string } | null;
  }): Promise<void>;
  /**
   * Help menu links as data. Replaces `core.start.chrome.setHelpExtension` (8 plugins). 1.1.
   */
  setHelpLinks(params: {
    appName: string;
    links: Array<{ label: string; href: string }>;
  }): Promise<void>;
}

export const BROWSER_CHROME_MODULE = defineModule<BrowserChromeHostCalls, None, None>({
  name: 'browser.chrome',
  side: 'browser',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['host_calls'],
  owner: '@elastic/appex-sharedux',
  description: 'Breadcrumbs, document title, badge and help links as data.',
  contributions: {},
  hostCalls: {
    setBreadcrumbs: {
      summary: 'Set breadcrumbs.',
      replaces: [{ api: 'core.start.chrome.setBreadcrumbs', plugins: 28 }],
      since: '1.0',
      scope: 'request',
    },
    setDocTitle: {
      summary: 'Set the document title.',
      replaces: [{ api: 'core.start.chrome.docTitle.change', plugins: 61 }],
      since: '1.0',
      scope: 'request',
    },
    resetDocTitle: {
      summary: 'Reset the document title.',
      replaces: [{ api: 'core.start.chrome.docTitle.reset', plugins: 32 }],
      since: '1.1',
      scope: 'request',
    },
    setBadge: {
      summary: 'Set the header badge.',
      replaces: [{ api: 'core.start.chrome.setBadge', plugins: 12 }],
      since: '1.1',
      scope: 'request',
    },
    setHelpLinks: {
      summary: 'Set help menu links.',
      replaces: [{ api: 'core.start.chrome.setHelpExtension', plugins: 8 }],
      since: '1.1',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.chrome.getChromeStyle$',
      plugins: 13,
      how: 'Mount context chromeStyle plus subscription (1.1).',
    },
    { api: 'core.start.chrome.getChromeStyle', plugins: 9, how: 'Mount context chromeStyle.' },
  ],
  omitted: [
    {
      api: 'core.start.chrome.setIsVisible',
      plugins: 6,
      reason: 'Full-screen apps; 1.1 candidate.',
    },
    { api: 'core.start.chrome.controls.aiButton', plugins: 5, reason: 'Long tail.' },
  ],
});
