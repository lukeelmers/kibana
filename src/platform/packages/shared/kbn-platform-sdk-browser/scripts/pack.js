/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Builds @kbn/platform-sdk-browser as a package that can be installed outside the Kibana repo:
 * CommonJS JavaScript plus .d.ts files, the JSON documents, and a package.json that declares
 * its dependencies. Then packs it with `npm pack`.
 *
 *   node src/platform/packages/shared/kbn-platform-sdk-browser/scripts/pack.js [outDir]
 *
 * Prints the absolute path of the tarball. Default outDir: <package>/target/npm.
 */

const Fs = require('fs');
const Path = require('path');
const { execFileSync } = require('child_process');

const PACKAGE_DIR = Path.resolve(__dirname, '..');
const REPO_ROOT = Path.resolve(PACKAGE_DIR, '../../../../..');
const outDir = Path.resolve(process.argv[2] || Path.join(PACKAGE_DIR, 'target/npm'));
const buildDir = Path.join(outDir, 'package');

const readJson = (path) => JSON.parse(Fs.readFileSync(path, 'utf8'));
const rootPackage = readJson(Path.join(REPO_ROOT, 'package.json'));
const versionOf = (name) =>
  rootPackage.dependencies[name] || rootPackage.devDependencies[name] || undefined;

Fs.rmSync(outDir, { recursive: true, force: true });
Fs.mkdirSync(buildDir, { recursive: true });

// A standalone tsconfig, so the output does not depend on Kibana's tsconfig base or paths.
const tsconfigPath = Path.join(outDir, 'tsconfig.json');
Fs.writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        rootDir: PACKAGE_DIR,
        outDir: buildDir,
        // CommonJS output: the source package.json has no "type", so node16 emits CommonJS
        module: 'node16',
        moduleResolution: 'node16',
        target: 'es2020',
        lib: ['es2022', 'dom'],
        declaration: true,
        strict: true,
        esModuleInterop: true,
        resolveJsonModule: true,
        skipLibCheck: true,
        types: [],
        typeRoots: [Path.join(REPO_ROOT, 'node_modules/@types')],
      },
      files: ['index.ts', 'remote.ts'].map((file) => Path.join(PACKAGE_DIR, file)),
    },
    null,
    2
  )
);
execFileSync(
  process.execPath,
  [Path.join(REPO_ROOT, 'node_modules/typescript/bin/tsc'), '-p', tsconfigPath],
  { stdio: 'inherit' }
);

// tsc copies the JSON files it imports. Copy the examples and the README too.
Fs.cpSync(Path.join(PACKAGE_DIR, 'spec'), Path.join(buildDir, 'spec'), { recursive: true });
Fs.copyFileSync(Path.join(PACKAGE_DIR, 'README.md'), Path.join(buildDir, 'README.md'));

const sourcePackage = readJson(Path.join(PACKAGE_DIR, 'package.json'));
const entry = (name) => ({ types: `./${name}.d.ts`, default: `./${name}.js` });
Fs.writeFileSync(
  Path.join(buildDir, 'package.json'),
  JSON.stringify(
    {
      name: sourcePackage.name,
      version: sourcePackage.version,
      description:
        'Browser contract between Kibana and remote apps (UI bundles built outside Kibana).',
      license: sourcePackage.license,
      main: './index.js',
      types: './index.d.ts',
      sideEffects: false,
      exports: {
        '.': entry('index'),
        './remote': entry('remote'),
        // same path as inside the Kibana repo, so a remote's build script works in both places
        './src/shared_dependencies.json': './src/shared_dependencies.json',
        './spec/manifest.schema.json': './spec/manifest.schema.json',
        './package.json': './package.json',
      },
      typesVersions: { '*': { remote: ['./remote.d.ts'] } },
      // only the host side (validateManifest, negotiate) needs semver; ./remote has no dependencies
      dependencies: { semver: `^${versionOf('semver')}` },
      peerDependencies: { '@types/react': '>=18' },
      peerDependenciesMeta: { '@types/react': { optional: true } },
    },
    null,
    2
  ) + '\n'
);

const tarball = execFileSync('npm', ['pack', '--silent', '--pack-destination', outDir], {
  cwd: buildDir,
  encoding: 'utf8',
})
  .trim()
  .split('\n')
  .pop();
// eslint-disable-next-line no-console
console.log(Path.join(outDir, tarball));
