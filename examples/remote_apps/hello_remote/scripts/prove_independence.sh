#!/usr/bin/env bash
#
# Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
# or more contributor license agreements. Licensed under the "Elastic License
# 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
# Public License v 1"; you may not use this file except in compliance with, at
# your election, the "Elastic License 2.0", the "GNU Affero General Public
# License v3.0 only", or the "Server Side Public License, v 1".
#

# Builds hello_remote outside the Kibana repo, the way a separate team's repo would:
# copies its sources to a temp dir, installs the packed @kbn/platform-sdk-browser tarball plus
# public npm packages with plain npm, type checks and builds. Nothing is resolved from the
# Kibana checkout after the SDK is packed.
#
#   examples/remote_apps/hello_remote/scripts/prove_independence.sh [work dir]
#
# The built remote lands in <work dir>/hello_remote/target. Serve it with
# --remoteApps.paths='["<work dir>/hello_remote/target"]' and run scripts/verify_in_kibana.js.

set -euo pipefail

REMOTE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$REMOTE_DIR/../../.." && pwd)"
WORK_DIR="${1:-$(mktemp -d "${TMPDIR:-/tmp}/remote-app-independence.XXXXXX")}"

case "$WORK_DIR" in
  "$REPO_ROOT"/*) echo "work dir must be outside the Kibana repo" >&2; exit 1 ;;
esac

mkdir -p "$WORK_DIR/sdk"
echo "packing @kbn/platform-sdk-browser"
TARBALL="$(node "$REPO_ROOT/src/platform/packages/shared/kbn-platform-sdk-browser/scripts/pack.js" "$WORK_DIR/sdk" | tail -n 1)"

APP_DIR="$WORK_DIR/hello_remote"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"
cp -R "$REMOTE_DIR/src" "$REMOTE_DIR/build.js" "$REMOTE_DIR/manifest.base.json" "$APP_DIR/"

# react-dom and typescript 5 only satisfy EUI peer dependencies; the bundle never imports react-dom
cat > "$APP_DIR/package.json" <<EOF
{
  "name": "hello-remote",
  "version": "1.0.0",
  "private": true,
  "scripts": { "build": "node build.js", "typecheck": "tsc --noEmit -p ." },
  "dependencies": {
    "@elastic/eui": "124.1.0",
    "@emotion/react": "11.14.0",
    "react": "18.2.0",
    "react-router-dom": "5.3.4"
  },
  "devDependencies": {
    "@kbn/platform-sdk-browser": "file:$TARBALL",
    "@rspack/core": "2.3.4",
    "@types/react": "18.2.79",
    "@types/react-router-dom": "5.3.3",
    "react-dom": "18.2.0",
    "semver": "7.8.6",
    "typescript": "^5.9.0"
  }
}
EOF

cat > "$APP_DIR/tsconfig.json" <<'EOF'
{
  "compilerOptions": {
    "target": "es2020",
    "module": "esnext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "jsxImportSource": "@emotion/react",
    "strict": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": []
  },
  "include": ["src/**/*", "manifest.base.json"]
}
EOF

cd "$APP_DIR"
echo "installing from the public npm registry into $APP_DIR"
npm install --no-audit --no-fund --loglevel=error --registry=https://registry.npmjs.org/
echo "type checking"
npx --no-install tsc --noEmit -p .
echo "building"
node build.js
echo
echo "built: $APP_DIR/target"
