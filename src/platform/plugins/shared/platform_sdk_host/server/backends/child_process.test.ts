/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { buildChildEnv, buildChildExecArgv } from './child_process';

describe('child process environment and flags', () => {
  it('passes an allowlist of the environment plus the SDK variables', () => {
    const env = buildChildEnv('s'.repeat(43), {
      PATH: '/usr/bin',
      HOME: '/home/kibana',
      LC_ALL: 'C',
      ELASTICSEARCH_PASSWORD: 'changeme',
      KBN_SDK_SECRET: 'from-parent',
      NODE_OPTIONS: '--require /tmp/evil.js',
      AWS_SECRET_ACCESS_KEY: 'x',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/kibana',
      LC_ALL: 'C',
      KBN_SDK_SECRET: 's'.repeat(43),
      KBN_SDK_LISTEN_HOST: '127.0.0.1',
      KBN_SDK_LISTEN_PORT: '0',
      KBN_SDK_PARENT_WATCH: 'stdin',
      KBN_SDK_LOG_TRANSPORT: 'stdout',
    });
  });

  it("inherits only Kibana's hardening flags, and adds the heap limit", () => {
    expect(
      buildChildExecArgv(512, [
        '--disallow-code-generation-from-strings',
        '--inspect=9229',
        '--require',
        '/tmp/evil.js',
        '--no-warnings',
        '--unhandled-rejections=warn',
        '--dns-result-order=ipv4first',
        '--max-old-space-size=4096',
        '--no-warnings',
      ])
    ).toEqual([
      '--disallow-code-generation-from-strings',
      '--no-warnings',
      '--unhandled-rejections=warn',
      '--dns-result-order=ipv4first',
      '--max-old-space-size=512',
    ]);
    expect(buildChildExecArgv(undefined, [])).toEqual([]);
  });
});
