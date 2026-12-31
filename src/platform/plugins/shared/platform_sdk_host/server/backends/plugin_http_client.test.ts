/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type Http from 'http';
import Net from 'net';
import type { AddressInfo } from 'net';
import { IDLE_SOCKET_MS, PluginHttpClient } from './plugin_http_client';

/**
 * A plugin server speaking just enough HTTP/1.1: it answers the first request on each connection
 * (kept alive), and resets the connection when the second request on it arrives, after reading it.
 * That is a plugin closing an idle kept-alive socket just as Kibana writes the next callback.
 */
async function resettingServer() {
  const received: string[] = [];
  const server = Net.createServer((socket) => {
    let requestsOnSocket = 0;
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffer.slice(0, end);
        const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
        if (buffer.length < end + 4 + length) return;
        buffer = buffer.slice(end + 4 + length);
        received.push(head.split(' ')[1]);
        requestsOnSocket++;
        if (requestsOnSocket === 1) {
          const body = '{"status":"ok"}';
          socket.write(
            `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\n` +
              `connection: keep-alive\r\n\r\n${body}`
          );
        } else {
          socket.resetAndDestroy();
          return;
        }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, received, close: () => server.close() };
}

describe('PluginHttpClient delivery (B2)', () => {
  it('counts a reset after the request was written as delivered and never re-sends it', async () => {
    const server = await resettingServer();
    const client = new PluginHttpClient(server.url, 's');
    try {
      await client.call('plugin_deliverEvents', { events: [] } as any, { timeoutMs: 5000 });
      await expect(
        client.call('plugin_deliverEvents', { events: [] } as any, { timeoutMs: 5000 })
      ).rejects.toMatchObject({
        code: 'unavailable',
        details: expect.objectContaining({ delivered: true }),
      });
      // 1 answered + 1 reset; no third copy.
      expect(server.received).toEqual(['/v1/events', '/v1/events']);
    } finally {
      client.destroy();
      server.close();
    }
  });

  it('re-sends an idempotent operation on a fresh socket after the same reset', async () => {
    const server = await resettingServer();
    const client = new PluginHttpClient(server.url, 's');
    try {
      await client.call('plugin_start', {} as any, { timeoutMs: 5000 });
      await expect(client.call('plugin_start', {} as any, { timeoutMs: 5000 })).resolves.toEqual({
        status: 'ok',
      });
      expect(server.received).toEqual(['/v1/start', '/v1/start', '/v1/start']);
    } finally {
      client.destroy();
      server.close();
    }
  });

  it('reports a refused connection as not delivered', async () => {
    const server = await resettingServer();
    server.close();
    const client = new PluginHttpClient(server.url, 's');
    try {
      await expect(
        client.call('tasks_v1_run', {} as any, { timeoutMs: 5000 })
      ).rejects.toMatchObject({
        code: 'unavailable',
        details: expect.objectContaining({ delivered: false }),
      });
    } finally {
      client.destroy();
    }
  });
});

describe('PluginHttpClient kept-alive sockets (B2)', () => {
  /** A plain keep-alive JSON server that counts connections. */
  async function countingServer() {
    let connections = 0;
    const server = Net.createServer((socket) => {
      connections++;
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          const end = buffer.indexOf('\r\n\r\n');
          if (end < 0) return;
          const length = Number(/content-length: (\d+)/i.exec(buffer.slice(0, end))?.[1] ?? 0);
          if (buffer.length < end + 4 + length) return;
          buffer = buffer.slice(end + 4 + length);
          const body = '{"ok":true}';
          socket.write(
            `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\n` +
              `connection: keep-alive\r\n\r\n${body}`
          );
        }
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      connections: () => connections,
      close: () => server.close(),
    };
  }

  it('reuses a free socket, but closes one idle for IDLE_SOCKET_MS instead of writing to it', async () => {
    const server = await countingServer();
    const client = new PluginHttpClient(server.url, 's');
    const realNow = Date.now;
    try {
      await client.call('plugin_start', {} as any, { timeoutMs: 5000 });
      await client.call('plugin_start', {} as any, { timeoutMs: 5000 });
      expect(server.connections()).toBe(1);
      // The free socket is now older than the plugin's keep-alive timeout allows to trust.
      const later = realNow() + IDLE_SOCKET_MS + 1;
      jest.spyOn(Date, 'now').mockImplementation(() => later);
      await client.call('plugin_start', {} as any, { timeoutMs: 5000 });
      expect(server.connections()).toBe(2);
    } finally {
      jest.restoreAllMocks();
      client.destroy();
      server.close();
    }
  });

  it('re-sends any operation once when a reused socket is reset before a byte was written', async () => {
    const server = await countingServer();
    const client = new PluginHttpClient(server.url, 's');
    const agent = (client as unknown as { agent: Http.Agent }).agent;
    try {
      await client.call('tasks_v1_run', {} as any, { timeoutMs: 5000 });
      // The free socket fails on its next write without sending anything, as a socket the plugin
      // reset while it sat in the pool does.
      const [free] = Object.values(agent.freeSockets).flat() as Net.Socket[];
      let reused = false;
      free.write = (() => {
        reused = true;
        process.nextTick(() =>
          free.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
        );
        return false;
      }) as never;
      await expect(client.call('tasks_v1_run', {} as any, { timeoutMs: 5000 })).resolves.toEqual({
        ok: true,
      });
      // The pooled socket was picked and failed; the retry went out on a new connection.
      expect(reused).toBe(true);
      expect(server.connections()).toBe(2);
    } finally {
      client.destroy();
      server.close();
    }
  });
});
