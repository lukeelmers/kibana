/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Builds the remote into ./target: bundle.js, its source map and manifest.json.
 *
 *   node examples/remote_apps/hello_remote/build.js
 *
 * Deliberately standalone: it only needs @rspack/core, semver and @kbn/platform-sdk-browser,
 * uses no Kibana build tooling and does not link the Kibana npm DLL. The packages in the SDK's
 * shared dependency allowlist are mapped to the host's window.__kbnSharedDeps__ globals;
 * everything else is bundled.
 *
 * The manifest gets:
 * - `shared`: one entry per shared package the bundle actually imports. The range is `^<version
 *   built against>` unless HELLO_REMOTE_SHARED (JSON, package to range) declares a range the
 *   author has tested, e.g. '{"@elastic/eui":">=123.6.0 <125"}'. A declared range must include
 *   the version the bundle was built against.
 * - `bundle.files`: every emitted file with its sha512 integrity value.
 *
 * HELLO_REMOTE_OUT overrides the output directory.
 */

const Crypto = require('crypto');
const Fs = require('fs');
const Path = require('path');
const { rspack } = require('@rspack/core');
const semver = require('semver');
const sharedDependencies = require('@kbn/platform-sdk-browser/src/shared_dependencies.json');
const baseManifest = require('./manifest.base.json');

const outputDir = Path.resolve(process.env.HELLO_REMOTE_OUT || Path.join(__dirname, 'target'));
const entry = 'bundle.js';
const declaredRanges = JSON.parse(process.env.HELLO_REMOTE_SHARED || '{}');

// import specifier -> [package, host global], e.g. 'react' -> ['react', '__kbnSharedDeps__.React']
const externalsBySpecifier = new Map(
  Object.entries(sharedDependencies).flatMap(([name, specifiers]) =>
    Object.entries(specifiers).map(([specifier, global]) => [specifier, [name, global]])
  )
);
const usedSharedPackages = new Set();

const config = {
  mode: 'production',
  context: __dirname,
  entry: './src/index.tsx',
  target: ['web', 'es2020'],
  devtool: 'source-map',
  output: {
    path: outputDir,
    filename: entry,
    clean: true,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
  },
  externalsType: 'var',
  externals: [
    ({ request }, callback) => {
      const external = externalsBySpecifier.get(request);
      if (!external) return callback();
      usedSharedPackages.add(external[0]);
      return callback(null, external[1]);
    },
  ],
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        loader: 'builtin:swc-loader',
        type: 'javascript/auto',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: {
              react: { runtime: 'automatic', importSource: '@emotion/react' },
            },
          },
        },
      },
    ],
  },
  performance: { hints: false },
};

const installedVersion = (name) =>
  JSON.parse(Fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version;

const sri = (file) =>
  `sha512-${Crypto.createHash('sha512').update(Fs.readFileSync(file)).digest('base64')}`;

rspack(config).run((error, stats) => {
  if (error || stats.hasErrors()) {
    // eslint-disable-next-line no-console
    console.error(error ?? stats.toString({ colors: true, all: false, errors: true }));
    process.exitCode = 1;
    return;
  }

  const shared = {};
  for (const name of [...usedSharedPackages].sort()) {
    const built = installedVersion(name);
    const range = declaredRanges[name] ?? `^${built}`;
    if (!semver.satisfies(built, range)) {
      // eslint-disable-next-line no-console
      console.error(`Declared range ${range} for ${name} does not include ${built}`);
      process.exitCode = 1;
      return;
    }
    shared[name] = range;
  }

  const files = {};
  // output.clean empties the directory first, so it holds exactly what this build emitted
  for (const name of Fs.readdirSync(outputDir).sort()) {
    files[name] = sri(Path.join(outputDir, name));
  }

  const manifest = { ...baseManifest, shared, bundle: { entry, files } };
  Fs.writeFileSync(Path.join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // eslint-disable-next-line no-console
  console.log(stats.toString({ colors: true, all: false, assets: true }));
  // eslint-disable-next-line no-console
  console.log(`\nBuilt ${manifest.id}@${manifest.version} into ${outputDir}`);
  // eslint-disable-next-line no-console
  console.log(`shared: ${JSON.stringify(shared)}`);
});
