/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { act } from 'react-dom/test-utils';
import { coreMock } from '@kbn/core/public/mocks';
import type { AppMountParameters } from '@kbn/core/public';
import type { HostDescriptor, RemoteAppManifest } from '@kbn/platform-sdk-browser';
import { mountRemoteApp } from './mount_remote_app';

const manifest: RemoteAppManifest = {
  id: 'helloRemote',
  version: '1.2.3',
  protocol: 1,
  title: 'Hello remote',
  needs: { http: '1.0', notifications: '1.0' },
  shared: { react: '^18.2.0' },
  contributes: { app: { id: 'helloRemote', title: 'Hello remote' } },
  bundle: { entry: 'bundle.js', files: { 'bundle.js': 'sha512-abc' } },
};

const compatibleHost: HostDescriptor = {
  protocol: [1],
  modules: { http: ['1.0'], notifications: ['1.0'] },
  shared: { react: '18.2.0' },
};
const incompatibleHost: HostDescriptor = {
  protocol: [1],
  modules: { http: ['2.0'], notifications: ['1.0'] },
  shared: { react: '17.0.2' },
};

const setup = (host: HostDescriptor | (() => HostDescriptor), allowIncompatible = false) => {
  const coreStart = coreMock.createStart({ basePath: '/abc' });
  // the current space adds to the base path; bundle URLs use the server base path only
  Object.defineProperty(coreStart.http.basePath, 'get', { value: () => '/abc/s/space' });
  const element = document.createElement('div');
  const params = {
    ...coreMock.createAppMountParameters('/app/helloRemote'),
    element,
  } as AppMountParameters;
  const remoteUnmount = jest.fn();
  const remote = { mount: jest.fn().mockResolvedValue(remoteUnmount) };
  const load = jest.fn().mockResolvedValue(remote);

  const mount = async () => {
    let unmount: () => void = () => {};
    await act(async () => {
      unmount = await mountRemoteApp({
        manifest,
        buildId: '0123456789abcdef',
        coreStart,
        params,
        allowIncompatible,
        load,
        getHost: typeof host === 'function' ? host : () => host,
      });
    });
    return unmount;
  };

  return { coreStart, element, params, remote, remoteUnmount, load, mount };
};

describe('mountRemoteApp', () => {
  it('loads a compatible remote from its versioned URL with its integrity and mounts it with the SDK', async () => {
    const { load, remote, remoteUnmount, params, mount } = setup(compatibleHost);

    const unmount = await mount();

    // server base path only, no space prefix: 1 cached copy for every space
    expect(load).toHaveBeenCalledWith(
      'helloRemote',
      '/abc/remote_apps/bundles/helloRemote/1.2.3/0123456789abcdef/bundle.js',
      'sha512-abc'
    );
    const [[sdk, mountParams]] = remote.mount.mock.calls;
    expect(Object.keys(sdk)).toEqual(['http', 'notifications']);
    expect(mountParams).toEqual({ element: params.element, history: params.history });

    unmount();
    expect(remoteUnmount).toHaveBeenCalledTimes(1);
    // the SDK is revoked once the remote unmounted
    expect(() => sdk.notifications.success({ title: 'late' })).toThrow('was revoked');
  });

  it('refuses an incompatible remote, lists the reasons and resets the breadcrumbs', async () => {
    const { load, element, coreStart, mount } = setup(incompatibleHost);

    const unmount = await mount();

    expect(load).not.toHaveBeenCalled();
    expect(element.textContent).toContain(
      'Hello remote is not compatible with this version of Kibana'
    );
    expect(element.textContent).toContain(
      'remote needs http@1.0, this Kibana serves http@2.0 (this Kibana is too new for it)'
    );
    expect(element.textContent).toContain(
      'remote needs shared package react ^18.2.0; this Kibana provides 17.0.2'
    );
    expect(coreStart.chrome.setBreadcrumbs).toHaveBeenCalledWith([{ text: 'Hello remote' }]);
    act(() => unmount());
    expect(element.textContent).toBe('');
  });

  it('loads an incompatible remote with a warning when the operator allows it', async () => {
    const { load, remote, coreStart, mount } = setup(incompatibleHost, true);

    await mount();

    expect(coreStart.notifications.toasts.addWarning).toHaveBeenCalledWith({
      title: 'Hello remote is not compatible with this Kibana and was loaded anyway',
      text: expect.stringContaining('remote needs http@1.0'),
    });
    expect(load).toHaveBeenCalled();
    // only the modules that matched are present
    expect(Object.keys(remote.mount.mock.calls[0][0])).toEqual(['notifications']);
  });

  it('shows an error page when the bundle cannot be loaded', async () => {
    const { load, element, mount } = setup(compatibleHost);
    load.mockRejectedValue(new Error('Failed to load bundle.js'));

    await mount();

    expect(element.textContent).toContain('Hello remote could not be started');
    expect(element.textContent).toContain('Failed to load bundle.js');
  });

  it('shows an error page when negotiation itself throws', async () => {
    const { element, mount } = setup(() => {
      throw new Error('host descriptor failed');
    });
    await mount();
    expect(element.textContent).toContain('host descriptor failed');
  });

  it('clears what the remote rendered and revokes the SDK when mount throws after rendering', async () => {
    const { remote, element, mount } = setup(compatibleHost);
    let sdk: { notifications: { success: (t: { title: string }) => void } } | undefined;
    remote.mount.mockImplementation(async (given, { element: target }) => {
      sdk = given;
      target.innerHTML = '<p>half rendered</p>';
      throw new Error('boom');
    });

    await mount();

    expect(element.textContent).not.toContain('half rendered');
    expect(element.textContent).toContain('boom');
    expect(() => sdk!.notifications.success({ title: 'late' })).toThrow('was revoked');
  });

  it('shows an error page when mount does not return an unmount function', async () => {
    const { remote, element, mount } = setup(compatibleHost);
    remote.mount.mockResolvedValue(undefined);

    await mount();

    expect(element.textContent).toContain(
      'mount() of remote app "helloRemote" did not return an unmount function'
    );
  });
});
