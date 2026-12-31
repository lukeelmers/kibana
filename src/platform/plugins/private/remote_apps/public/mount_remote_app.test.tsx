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
  title: 'Hello remote',
  sdk: { requires: { http: 1 } },
  shared: { react: '^18.2.0' },
  app: { id: 'helloRemote', title: 'Hello remote' },
  bundle: { entry: 'bundle.js' },
};

const compatibleHost: HostDescriptor = { sdk: { http: [1] }, shared: { react: '18.2.0' } };
const incompatibleHost: HostDescriptor = { sdk: { http: [2] }, shared: { react: '17.0.2' } };

const setup = (host: HostDescriptor, allowIncompatible = false) => {
  const coreStart = coreMock.createStart({ basePath: '/abc' });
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
        host,
        coreStart,
        params,
        allowIncompatible,
        load,
      });
    });
    return unmount;
  };

  return { coreStart, element, params, remote, remoteUnmount, load, mount };
};

describe('mountRemoteApp', () => {
  it('loads a compatible remote from its versioned bundle URL and mounts it with the SDK', async () => {
    const { load, remote, remoteUnmount, params, mount } = setup(compatibleHost);

    const unmount = await mount();

    expect(load).toHaveBeenCalledWith(
      'helloRemote',
      '/abc/remote_apps/bundles/helloRemote/1.2.3/bundle.js'
    );
    const [[sdk, mountParams]] = remote.mount.mock.calls;
    expect(Object.keys(sdk)).toEqual(['http']);
    expect(mountParams).toEqual({ element: params.element, history: params.history });

    unmount();
    expect(remoteUnmount).toHaveBeenCalledTimes(1);
  });

  it('refuses an incompatible remote and lists what does not match', async () => {
    const { load, element, mount } = setup(incompatibleHost);

    const unmount = await mount();

    expect(load).not.toHaveBeenCalled();
    expect(element.textContent).toContain(
      'Hello remote is not compatible with this version of Kibana'
    );
    expect(element.textContent).toContain(
      'SDK module http@1 is required; this Kibana provides http@2.'
    );
    expect(element.textContent).toContain(
      'Shared dependency react ^18.2.0 is required; this Kibana provides 17.0.2.'
    );
    act(() => unmount());
    expect(element.textContent).toBe('');
  });

  it('loads an incompatible remote with a warning when allowIncompatible is set', async () => {
    const { load, remote, coreStart, mount } = setup(incompatibleHost, true);

    await mount();

    expect(coreStart.notifications.toasts.addWarning).toHaveBeenCalledWith({
      title: 'Hello remote is not compatible with this Kibana and was loaded anyway',
    });
    expect(load).toHaveBeenCalled();
    // the SDK is built from the modules this host implements, so http@1 is still there
    expect(Object.keys(remote.mount.mock.calls[0][0])).toEqual(['http']);
  });

  it('shows an error page when the bundle cannot be loaded', async () => {
    const { load, element, mount } = setup(compatibleHost);
    load.mockRejectedValue(new Error('Failed to load bundle.js'));

    await mount();

    expect(element.textContent).toContain('Hello remote could not be started');
    expect(element.textContent).toContain('Failed to load bundle.js');
  });

  it('shows an error page when the remote throws while mounting', async () => {
    const { remote, element, mount } = setup(compatibleHost);
    remote.mount.mockRejectedValue(new Error('boom'));

    await mount();

    expect(element.textContent).toContain('boom');
  });
});
