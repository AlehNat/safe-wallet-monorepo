#!/usr/bin/env bash
set -euo pipefail

corepack enable
corepack prepare yarn@4.14.1 --activate

# Cypress binary install is unused for static export and blows past Vercel memory/time.
node <<'NODE'
const fs = require('fs')
const path = 'apps/web/package.json'
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'))
for (const name of ['cypress', '@argos-ci/cypress', '@testing-library/cypress']) {
  delete pkg.devDependencies?.[name]
}
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
NODE

export YARN_ENABLE_IMMUTABLE_INSTALLS=0
export YARN_ENABLE_CONSTRAINTS_CHECKS=0
yarn workspaces focus @safe-global/web
