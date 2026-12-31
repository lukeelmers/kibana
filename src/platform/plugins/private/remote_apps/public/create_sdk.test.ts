/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { act } from 'react-dom/test-utils';
import { BehaviorSubject } from 'rxjs';
import { coreMock } from '@kbn/core/public/mocks';
import { SDK_MODULE_VERSIONS } from '@kbn/platform-sdk-browser';
import { createPlatformSdk, PROVIDED_SDK_MODULES } from './create_sdk';

const setup = () => {
  const core = coreMock.createStart();
  const sdk = createPlatformSdk({ core, appBasePath: '/app/helloRemote' }, SDK_MODULE_VERSIONS);
  return { core, sdk };
};

describe('createPlatformSdk', () => {
  it('provides every module this version of the SDK package defines', () => {
    for (const [name, major] of Object.entries(SDK_MODULE_VERSIONS)) {
      expect(PROVIDED_SDK_MODULES[name]).toContain(major);
    }
  });

  it('only includes the modules the remote requires', () => {
    const core = coreMock.createStart();
    const sdk = createPlatformSdk({ core, appBasePath: '/app/x' }, { http: 1, workflows: 1 });
    expect(Object.keys(sdk)).toEqual(['http']);
  });

  describe('http', () => {
    it('sends JSON bodies and options to core http', async () => {
      const { core, sdk } = setup();
      core.http.fetch.mockResolvedValue({ ok: true });

      await expect(
        sdk.http.post('/api/thing', { a: 1 }, { query: { q: 'x' }, version: '2023-10-31' })
      ).resolves.toEqual({ ok: true });
      expect(core.http.fetch).toHaveBeenCalledWith('/api/thing', {
        method: 'POST',
        body: '{"a":1}',
        query: { q: 'x' },
        headers: undefined,
        version: '2023-10-31',
      });
    });

    it('rejects with a plain error carrying status and body', async () => {
      const { core, sdk } = setup();
      core.http.fetch.mockRejectedValue(
        Object.assign(new Error('Not Found'), { response: { status: 404 }, body: { error: 'x' } })
      );

      await expect(sdk.http.get('/api/missing')).rejects.toMatchObject({
        name: 'HttpError',
        message: 'Not Found',
        status: 404,
        body: { error: 'x' },
      });
    });
  });

  it('maps toasts to core notifications with plain strings', () => {
    const { core, sdk } = setup();
    sdk.notifications.success({ title: 'Saved' });
    sdk.notifications.warning({ title: 'Careful', text: 'details' });
    sdk.notifications.danger({ title: 'Failed' });

    expect(core.notifications.toasts.addSuccess).toHaveBeenCalledWith({ title: 'Saved' });
    expect(core.notifications.toasts.addWarning).toHaveBeenCalledWith({
      title: 'Careful',
      text: 'details',
    });
    expect(core.notifications.toasts.addDanger).toHaveBeenCalledWith({ title: 'Failed' });
  });

  it('sets breadcrumbs that navigate in-page and the document title', () => {
    const { core, sdk } = setup();
    sdk.chrome.setBreadcrumbs([{ text: 'Home', href: '/app/helloRemote' }, { text: 'Page' }]);
    sdk.chrome.setDocTitle('Page');

    const [[crumbs]] = core.chrome.setBreadcrumbs.mock.calls;
    expect(crumbs.map(({ text, href }) => ({ text, href }))).toEqual([
      { text: 'Home', href: '/app/helloRemote' },
      { text: 'Page', href: undefined },
    ]);
    const event = { preventDefault: jest.fn() };
    crumbs[0].onClick!(event as never);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(core.application.navigateToUrl).toHaveBeenCalledWith('/app/helloRemote');
    expect(crumbs[1].onClick).toBeUndefined();
    expect(core.chrome.docTitle.change).toHaveBeenCalledWith('Page');
  });

  it('exposes navigation with the app base path', async () => {
    const { core, sdk } = setup();
    core.application.getUrlForApp.mockReturnValue('/app/discover#/x');

    expect(sdk.navigation.appBasePath).toBe('/app/helloRemote');
    expect(sdk.navigation.getUrlForApp('discover', { path: '#/x' })).toBe('/app/discover#/x');
    await sdk.navigation.navigateToApp('discover', { path: '#/x' });
    expect(core.application.navigateToApp).toHaveBeenCalledWith('discover', { path: '#/x' });
  });

  it('returns a copy of capabilities', () => {
    const { core, sdk } = setup();
    const capabilities = sdk.capabilities.get();
    expect(capabilities).toEqual(core.application.capabilities);
    expect(capabilities).not.toBe(core.application.capabilities);
  });

  it('reads declared ui settings and returns undefined for unknown ones', async () => {
    const { core, sdk } = setup();
    core.uiSettings.isDeclared.mockImplementation((key) => key === 'dateFormat');
    core.uiSettings.get.mockReturnValue('MMM D');

    await expect(sdk.uiSettings.get('dateFormat')).resolves.toBe('MMM D');
    await expect(sdk.uiSettings.get('nope')).resolves.toBeUndefined();
  });

  it('exposes the locale', () => {
    expect(setup().sdk.i18n.locale).toBe('en');
  });

  it('reports the theme as plain data and supports unsubscribing', () => {
    const { core, sdk } = setup();
    const theme$ = new BehaviorSubject({ darkMode: false, name: 'borealis' });
    core.theme.theme$ = theme$;
    core.theme.getTheme.mockReturnValue({ darkMode: false, name: 'borealis' });

    expect(sdk.theme.get()).toEqual({ darkMode: false, name: 'borealis' });

    const callback = jest.fn();
    const unsubscribe = sdk.theme.subscribe(callback);
    theme$.next({ darkMode: true, name: 'borealis' });
    unsubscribe();
    theme$.next({ darkMode: false, name: 'borealis' });

    expect(callback.mock.calls).toEqual([
      [{ darkMode: false, name: 'borealis' }],
      [{ darkMode: true, name: 'borealis' }],
    ]);
  });

  it('renders inside the host context providers', () => {
    const { core, sdk } = setup();
    const element = document.createElement('div');

    let unmount = () => {};
    act(() => {
      unmount = sdk.rendering.render('remote content', element);
    });
    expect(core.rendering.addContext).toHaveBeenCalledWith('remote content');
    expect(element.textContent).toBe('remote content');
    act(() => unmount());
    expect(element.textContent).toBe('');
  });
});
