/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * The remote owns its translations: the host only tells it the locale
 * (sdk.i18n.locale). A real remote would load a messages file per locale.
 */
const en = {
  title: 'Hello remote',
  statusTab: 'Kibana status',
  themeTab: 'Theme',
  intro:
    'This page is a remote app: built outside the Kibana build and mounted through @kbn/platform-sdk-browser.',
  loading: 'Loading status',
  kibanaVersion: 'Kibana version',
  overallStatus: 'Overall status',
  statusSummary: 'Summary',
  refresh: 'Refresh status',
  refreshed: 'Status refreshed',
  refreshFailed: 'Could not load Kibana status',
  warn: 'Show a warning',
  warning: 'This is a warning from a remote app',
  darkMode: 'Dark mode',
  themeName: 'Theme name',
  locale: 'Locale',
  on: 'on',
  off: 'off',
  themeHint: 'Change the color mode in your user profile; this page follows it.',
  openHome: 'Open Kibana home',
};

export type MessageKey = keyof typeof en;

const messagesByLocale: Record<string, Partial<Record<MessageKey, string>>> = { en };

export const createTranslate =
  (locale: string) =>
  (key: MessageKey): string =>
    messagesByLocale[locale]?.[key] ?? en[key];
