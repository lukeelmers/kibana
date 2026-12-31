/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/* eslint-disable no-console */

/**
 * Browser checks for hello_remote mounted in a running Kibana (Playwright, from Kibana's
 * node_modules). 14 checks of the app, plus the script integrity attribute.
 *
 *   KIBANA_DIR=<kibana checkout> KIBANA_URL=http://localhost:5630 OUT=<dir> PREFIX=<name> \
 *     [BASE_PATH=/rv] [SPACE=other] [EXPECT=refused] node verify_in_kibana.js
 *
 * BASE_PATH is the server base path (server.basePath). SPACE runs everything in that space,
 * creating it if needed. EXPECT=refused checks the incompatible error page instead.
 */

const { createRequire } = require('module');
const Fs = require('fs');
const Path = require('path');

const kibanaDir = process.env.KIBANA_DIR;
const { chromium } = createRequire(Path.join(kibanaDir, 'package.json'))('playwright');
const origin = process.env.KIBANA_URL || 'http://localhost:5630';
const basePath = process.env.BASE_PATH || '';
const space = process.env.SPACE || '';
const outDir = process.env.OUT;
const prefix = process.env.PREFIX || 'dev';
const expect = process.env.EXPECT || 'works';
const user = process.env.KIBANA_USER || 'elastic';
const password = process.env.KIBANA_PASSWORD || 'changeme';

const serverUrl = `${origin}${basePath}`;
const appRoot = `${serverUrl}${space ? `/s/${space}` : ''}`;
const bundlePattern = new RegExp(
  `^${origin}${basePath}/remote_apps/bundles/helloRemote/[^/]+/[0-9a-f]{16}/bundle\\.js$`
);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

const api = async (method, path, body) => {
  const response = await fetch(`${serverUrl}${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
      'content-type': 'application/json',
      'kbn-xsrf': 'true',
      'x-elastic-internal-origin': 'Kibana',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return response.status;
};

(async () => {
  Fs.mkdirSync(outDir, { recursive: true });
  // classic navigation in the spaces used, so the remote's nav link is in the side nav
  await api('PUT', '/api/spaces/space/default', {
    id: 'default',
    name: 'Default',
    solution: 'classic',
    disabledFeatures: [],
  });
  if (space) {
    const status = await api('POST', '/api/spaces/space', {
      id: space,
      name: space,
      solution: 'classic',
      disabledFeatures: [],
    });
    console.log(`space ${space}: ${status}`);
  }

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // skip the home page welcome overlay
  await context.addInitScript(() => window.localStorage.setItem('home:welcome:show', 'false'));
  const page = await context.newPage();

  const bundleRequests = [];
  const consoleErrors = [];
  page.on('request', (request) => {
    if (request.url().includes('/remote_apps/bundles/')) bundleRequests.push(request.url());
  });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      consoleErrors.push(`[${message.type()}] ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => consoleErrors.push(`[pageerror] ${error.message}`));
  const setDarkMode = (darkMode) =>
    page.evaluate(
      async ({ value, path }) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'kbn-xsrf': 'true',
            'x-elastic-internal-origin': 'Kibana',
          },
          body: JSON.stringify({ userSettings: { darkMode: value } }),
        });
        return response.status;
      },
      { value: darkMode, path: `${basePath}/internal/security/user_profile/_data` }
    );
  const shot = (name) => page.screenshot({ path: Path.join(outDir, `${prefix}-${name}.png`) });

  // log in
  await page.goto(`${serverUrl}/login`);
  await page.fill('[data-test-subj="loginUsername"]', user);
  await page.fill('[data-test-subj="loginPassword"]', password);
  await page.click('[data-test-subj="loginSubmit"]');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 120000 });
  await page.goto(`${appRoot}/app/home#/`);
  await setDarkMode('light');
  await page.reload();
  await page.waitForSelector('[data-test-subj="headerGlobalNav"]', { timeout: 120000 });

  // 1. the app is registered from the manifest before any remote code is fetched
  await page.click('[data-test-subj="toggleNavButton"]').catch(() => {});
  const navLink = page.locator('a[href$="/app/helloRemote"]').first();
  await navLink.waitFor({ state: 'attached', timeout: 30000 }).catch(() => {});
  check('nav link registered from manifest', (await navLink.count()) > 0);
  await navLink.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(1500);
  check(
    'bundle not requested before mount',
    bundleRequests.length === 0,
    `${bundleRequests.length} requests`
  );
  await shot('01-nav-before-mount');

  // 2. mounting fetches the bundle
  await navLink.click().catch(() => page.goto(`${appRoot}/app/helloRemote`));
  if (expect === 'refused') {
    await page
      .waitForSelector('[data-test-subj="remoteAppIncompatible"]', { timeout: 60000 })
      .catch(() => {});
    const refused = page.locator('[data-test-subj="remoteAppIncompatible"]');
    check('incompatible remote refused with error page', (await refused.count()) === 1);
    check('bundle not requested for refused remote', bundleRequests.length === 0);
    console.log((await refused.innerText().catch(() => '')).trim());
    await shot('02-refused');
  } else {
    await page
      .waitForSelector('[data-test-subj="helloRemoteApp"]', { timeout: 60000 })
      .catch(() => {});
    await page
      .waitForSelector('[data-test-subj="helloRemoteStatus"]', { timeout: 30000 })
      .catch(() => {});
    check(
      'bundle fetched on first mount, from the server base path with the build id',
      bundleRequests.length === 1 && bundlePattern.test(bundleRequests[0]),
      bundleRequests.join(', ')
    );
    const integrity = await page
      .locator('script[src*="/remote_apps/bundles/"]')
      .first()
      .getAttribute('integrity')
      .catch(() => null);
    check(
      '(extra) bundle script carries an sha512 integrity attribute',
      /^sha512-/.test(integrity || ''),
      integrity || 'none'
    );
    const statusText = await page
      .locator('[data-test-subj="helloRemoteStatus"]')
      .innerText()
      .catch(() => '');
    check(
      'status view renders /api/status data via sdk.http',
      /\d+\.\d+\.\d+/.test(statusText),
      statusText.replace(/\s+/g, ' ')
    );
    const crumbs = await page
      .locator('[data-test-subj="breadcrumbs"]')
      .innerText()
      .catch(() => '');
    check(
      'breadcrumbs set',
      crumbs.includes('Hello remote') && crumbs.includes('Kibana status'),
      crumbs.replace(/\s+/g, ' ')
    );
    check(
      'document title set',
      (await page.title()).startsWith('Kibana status - Hello remote'),
      await page.title()
    );
    await shot('02-status-view');

    // 3. toasts
    await page.click('[data-test-subj="helloRemoteRefresh"]').catch(() => {});
    const toast = page.locator('.euiToast', { hasText: 'Status refreshed' });
    await toast.waitFor({ timeout: 15000 }).catch(() => {});
    check('success toast shown', (await toast.count()) > 0);
    await page.click('[data-test-subj="helloRemoteWarn"]').catch(() => {});
    const warning = page.locator('.euiToast', { hasText: 'warning from a remote app' });
    await warning.waitFor({ timeout: 15000 }).catch(() => {});
    check('warning toast shown', (await warning.count()) > 0);
    await shot('03-toasts');

    // 4. client-side routing to the second view
    await page.click('[data-test-subj="helloRemoteTab-theme"]').catch(() => {});
    await page
      .waitForSelector('[data-test-subj="helloRemoteTheme"]', { timeout: 15000 })
      .catch(() => {});
    check(
      'theme view renders after client-side navigation',
      page.url().endsWith(`${space ? `/s/${space}` : ''}/app/helloRemote/theme`),
      page.url()
    );
    const themeCrumbs = await page
      .locator('[data-test-subj="breadcrumbs"]')
      .innerText()
      .catch(() => '');
    check(
      'breadcrumbs updated on route change',
      themeCrumbs.includes('Theme'),
      themeCrumbs.replace(/\s+/g, ' ')
    );
    await shot('04-theme-view');

    // 5. unmount and remount
    await page.click('text=Open Kibana home').catch(() => {});
    await page.waitForURL(/\/app\/home/, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1000);
    check(
      'unmounted when leaving the app',
      (await page.locator('[data-test-subj="helloRemoteApp"]').count()) === 0
    );
    await page.goBack();
    await page
      .waitForSelector('[data-test-subj="helloRemoteTheme"]', { timeout: 30000 })
      .catch(() => {});
    check(
      'remounted on return',
      (await page.locator('[data-test-subj="helloRemoteTheme"]').count()) === 1
    );
    check(
      'bundle not fetched again on remount',
      bundleRequests.length === 1,
      `${bundleRequests.length} requests`
    );
    await shot('05-remounted');

    // 6. dark mode follows the host (user profile setting, then reload)
    const darkStatus = await setDarkMode('dark');
    await page.reload();
    await page
      .waitForSelector('[data-test-subj="helloRemoteTheme"]', { timeout: 60000 })
      .catch(() => {});
    const themeText = await page
      .locator('[data-test-subj="helloRemoteTheme"]')
      .innerText()
      .catch(() => '');
    const background = await page
      .locator('[data-test-subj="helloRemoteTheme"]')
      .evaluate((el) => getComputedStyle(el).backgroundColor)
      .catch(() => '');
    check(
      'dark mode reported through sdk.theme and applied by host EUI',
      /Dark mode\s+on/.test(themeText),
      `profile update ${darkStatus}, panel background ${background}`
    );
    await shot('06-dark-mode');
    await setDarkMode('light');
  }

  console.log('\nConsole errors and warnings:');
  for (const line of consoleErrors) console.log(`  ${line.slice(0, 400)}`);
  const core = results.filter((result) => !result.name.startsWith('(extra)'));
  console.log(
    `\n${core.filter((result) => result.ok).length}/${core.length} checks passed${
      results.length > core.length
        ? `, extras ${results.filter((r) => r.name.startsWith('(extra)') && r.ok).length}/${results.length - core.length}`
        : ''
    }`
  );
  Fs.writeFileSync(
    Path.join(outDir, `${prefix}-results.json`),
    JSON.stringify({ results, bundleRequests, consoleErrors }, null, 2)
  );
  await browser.close();
  process.exitCode = results.every((result) => result.ok) ? 0 : 1;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
