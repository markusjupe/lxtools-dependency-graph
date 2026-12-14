#!/usr/bin/env bash
# Build the iApps LX RPM for LXTools Dependency Graph.
# Requires: node, rpmbuild.   Output: build/RPMS/noarch/*.rpm
set -euo pipefail
cd "$(dirname "$0")"

APP=DependencyGraphExplorer
VERSION=$(node -p "require('./src/nodejs/lib/depgraph-core.js').VERSION")
RELEASE=${RELEASE:-0001}
STAGE=build/stage/$APP

echo "== tests"
node test/core.test.js

echo "== assemble presentation (self-contained index.html, no CDN)"
rm -rf build/stage && mkdir -p "$STAGE/nodejs/lib" "$STAGE/presentation"
# Script is written to a file, not piped to `node -`: BIG-IP's restnoded-era Node (6.x) does not accept stdin.
cat > build/assemble.js <<'EOF'
const fs = require('fs');
const core = fs.readFileSync('src/nodejs/lib/depgraph-core.js', 'utf8');
let html = fs.readFileSync('src/presentation/index.src.html', 'utf8');
html = html.replace('/*__CORE__*/', () => core);
fs.writeFileSync('build/stage/DependencyGraphExplorer/presentation/index.html', html);
EOF
node build/assemble.js
cp src/nodejs/depGraphWorker.js "$STAGE/nodejs/"
cp src/nodejs/config.json "$STAGE/nodejs/"
cp src/nodejs/lib/depgraph-core.js "$STAGE/nodejs/lib/"
echo '{"tags":["PLUGIN","IAPP"]}' > "$STAGE/manifest.json"

echo "== rpmbuild"
mkdir -p build/rpmbuild/{BUILD,RPMS,SOURCES,SPECS,SRPMS}
rpmbuild -bb \
  --define "_topdir $PWD/build/rpmbuild" \
  --define "_stagedir $PWD/build/stage" \
  --define "app_name $APP" \
  --define "app_version $VERSION" \
  --define "app_release $RELEASE" \
  --define "_binary_payload w9.gzdio" \
  lxtools-dependency-graph.spec >/dev/null

mkdir -p build/RPMS
cp build/rpmbuild/RPMS/noarch/*.rpm build/RPMS/
ls -l build/RPMS
