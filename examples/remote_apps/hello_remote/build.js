/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Builds the remote into ./target: bundle.js plus manifest.json.
 *
 *   node examples/remote_apps/hello_remote/build.js
 *
 * Deliberately standalone: it only needs @rspack/core and @kbn/platform-sdk-browser,
 * uses no Kibana build tooling and does not link the Kibana npm DLL. The packages
 * in the SDK's shared dependency allowlist are mapped to the host's
 * window.__kbnSharedDeps__ globals; everything else is bundled.
 */

const Fs = require('fs');
const Path = require('path');
const { rspack } = require('@rspack/core');
const sharedDependencies = require('@kbn/platform-sdk-browser/src/shared_dependencies.json');
const baseManifest = require('./manifest.base.json');

const outputDir = Path.resolve(__dirname, 'target');
const entry = 'bundle.js';

// import specifier -> host global, e.g. 'react' -> '__kbnSharedDeps__.React'
const externals = Object.assign({}, ...Object.values(sharedDependencies));

// the remote supports any host whose shared packages are semver-compatible with
// the versions it was built and tested against
const shared = Object.fromEntries(
  Object.keys(sharedDependencies).map((name) => [
    name,
    `^${JSON.parse(Fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version}`,
  ])
);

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
  externals,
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

rspack(config).run((error, stats) => {
  if (error || stats.hasErrors()) {
    // eslint-disable-next-line no-console
    console.error(error ?? stats.toString({ colors: true, all: false, errors: true }));
    process.exitCode = 1;
    return;
  }

  const manifest = { ...baseManifest, shared, bundle: { entry } };
  Fs.writeFileSync(Path.join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // eslint-disable-next-line no-console
  console.log(stats.toString({ colors: true, all: false, assets: true }));
  // eslint-disable-next-line no-console
  console.log(`\nBuilt ${manifest.id}@${manifest.version} into ${outputDir}`);
});
