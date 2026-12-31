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
import type { SdkModules } from '@kbn/platform-sdk-browser';
import { SDK_MODULE_VERSIONS } from '@kbn/platform-sdk-browser';
import { createPlatformSdk, MODULE_FACTORIES } from './create_sdk';
import { HOST_SDK_MODULES } from './host_modules';

const setup = (modules: Record<string, string> = { ...SDK_MODULE_VERSIONS }) => {
  const core = coreMock.createStart();
  const { sdk, revoke } = createPlatformSdk(
    { core, remoteId: 'helloRemote', appBasePath: '/app/helloRemote', uiSettings: ['dateFormat'] },
    modules
  );
  return { core, sdk: sdk as SdkModules, revoke };
};

describe('createPlatformSdk', () => {
  it('implements exactly the versions the host advertises, and every module the SDK package defines', () => {
    expect(
      Object.fromEntries(
        Object.entries(MODULE_FACTORIES).map(([name, versions]) => [name, Object.keys(versions)])
      )
    ).toEqual(HOST_SDK_MODULES);
    for (const [name, version] of Object.entries(SDK_MODULE_VERSIONS)) {
      expect(HOST_SDK_MODULES[name]).toContain(version);
    }
  });

  it('only includes the modules negotiation matched, looked up by own key', () => {
    const { sdk } = setup(
      JSON.parse(
        '{"http":"1.0","workflows":"1.0","constructor":"1.0","__proto__":"1.0","theme":"9.0"}'
      )
    );
    expect(Object.keys(sdk)).toEqual(['http']);
  });

  describe('http', () => {
    it('sends JSON bodies and options to core http with an abort signal', async () => {
      const { core, sdk } = setup();
      core.http.fetch.mockResolvedValue({ ok: true } as never);

      await expect(
        sdk.http.post('/api/thing', { a: 1 }, { query: { q: 'x' }, version: '2023-10-31' })
      ).resolves.toEqual({ ok: true });
      expect(core.http.fetch).toHaveBeenCalledWith('/api/thing', {
        method: 'POST',
        body: '{"a":1}',
        query: { q: 'x' },
        headers: undefined,
        version: '2023-10-31',
        signal: expect.any(AbortSignal),
      });
    });

    it('rejects with a PlatformSdkError carrying code, status and body', async () => {
      const { core, sdk } = setup();
      core.http.fetch.mockRejectedValue(
        Object.assign(new Error('Not Found'), { response: { status: 404 }, body: { error: 'x' } })
      );

      await expect(sdk.http.get('/api/missing')).rejects.toMatchObject({
        name: 'PlatformSdkError',
        code: 'not_found',
        message: 'Not Found',
        statusCode: 404,
        details: { body: { error: 'x' } },
      });
    });

    it('allows only allowlisted request headers', async () => {
      const { core, sdk } = setup();
      core.http.fetch.mockResolvedValue({} as never);
      await expect(
        sdk.http.get('/api/x', { headers: { 'Content-Type': 'application/json', accept: '*/*' } })
      ).resolves.toEqual({});
      await expect(
        sdk.http.get('/api/x', { headers: { 'x-elastic-internal-origin': 'Kibana' } })
      ).rejects.toMatchObject({ code: 'bad_request' });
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

  it('reads only the ui settings the manifest declares', async () => {
    const { core, sdk } = setup();
    core.uiSettings.isDeclared.mockReturnValue(true);
    core.uiSettings.get.mockReturnValue('MMM D');

    await expect(sdk.uiSettings.get('dateFormat')).resolves.toBe('MMM D');
    await expect(sdk.uiSettings.get('remoteApps:registry')).resolves.toBeUndefined();
    expect(core.uiSettings.get).toHaveBeenCalledTimes(1);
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

  describe('after revoke (the remote unmounted)', () => {
    it('every method fails with scope_closed', async () => {
      const { core, sdk, revoke } = setup();
      core.theme.theme$ = new BehaviorSubject({ darkMode: false, name: 'borealis' });
      revoke();

      const closed = { name: 'PlatformSdkError', code: 'scope_closed' };
      expect(() => sdk.notifications.success({ title: 'x' })).toThrow(
        'The SDK of remote app "helloRemote" was revoked when the app unmounted'
      );
      for (const call of [
        () => sdk.notifications.warning({ title: 'x' }),
        () => sdk.notifications.danger({ title: 'x' }),
        () => sdk.chrome.setBreadcrumbs([{ text: 'LEAKED BREADCRUMB' }]),
        () => sdk.chrome.setDocTitle('LEAKED TITLE'),
        () => sdk.navigation.getUrlForApp('home'),
        () => sdk.capabilities.get(),
        () => sdk.theme.get(),
        () => sdk.theme.subscribe(() => {}),
        () => sdk.rendering.render('x', document.createElement('div')),
        () => sdk.http.prependBasePath('/x'),
      ]) {
        expect(call).toThrow(expect.objectContaining(closed));
      }
      await expect(sdk.http.get('/api/status')).rejects.toMatchObject(closed);
      await expect(sdk.navigation.navigateToApp('home')).rejects.toMatchObject(closed);
      await expect(sdk.uiSettings.get('dateFormat')).rejects.toMatchObject(closed);

      expect(core.notifications.toasts.addSuccess).not.toHaveBeenCalled();
      expect(core.chrome.setBreadcrumbs).not.toHaveBeenCalled();
      expect(core.chrome.docTitle.change).not.toHaveBeenCalled();
      expect(core.http.fetch).not.toHaveBeenCalled();
    });

    it('closes theme subscriptions, unmounts roots and aborts http calls in flight', async () => {
      const { core, sdk, revoke } = setup();
      const theme$ = new BehaviorSubject({ darkMode: false, name: 'borealis' });
      core.theme.theme$ = theme$;
      let signal: AbortSignal | undefined;
      core.http.fetch.mockImplementation(((path: string, options: { signal: AbortSignal }) => {
        signal = options.signal;
        return new Promise((_, reject) =>
          options.signal.addEventListener('abort', () => reject(new Error('aborted')))
        );
      }) as never);

      const callback = jest.fn();
      sdk.theme.subscribe(callback);
      const element = document.createElement('div');
      act(() => {
        sdk.rendering.render('remote content', element);
      });
      const pending = sdk.http.get('/api/slow');

      act(() => revoke());
      theme$.next({ darkMode: true, name: 'borealis' });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(element.textContent).toBe('');
      expect(signal?.aborted).toBe(true);
      await expect(pending).rejects.toMatchObject({ code: 'scope_closed' });
      expect(() => revoke()).not.toThrow();
    });
  });
});
