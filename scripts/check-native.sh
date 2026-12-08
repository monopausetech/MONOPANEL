#!/usr/bin/env bash
# Checks that MonoPanel's native modules (better-sqlite3, node-pty) load under the installed Node.js.
# A Node.js / module mismatch does not give an error message — node just crashes (segmentation fault),
# so this runs the modules in a child process and rebuilds them if they crash.
#
#   bash scripts/check-native.sh          check only (exit 0 = fine)
#   bash scripts/check-native.sh --fix    rebuild the modules from source if the check fails
#
# Exit codes: 0 ok, 1 modules broken, 2 Node.js too old for this MonoPanel version.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

need=$(node -p "((require('./package.json').engines || {}).node || '').match(/\d+/)?.[0] || 22" 2>/dev/null || echo 22)
major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$major" -lt "$need" ]; then
  echo "Node.js $(node -v 2>/dev/null || echo '(missing)') is too old: MonoPanel needs Node.js $need or newer." >&2
  exit 2
fi

JS="
  const D = require('better-sqlite3');
  const d = new D(':memory:');
  d.prepare('CREATE TABLE t (x)').run(); d.prepare('INSERT INTO t VALUES (?)').run(1);
  if (d.prepare('SELECT x FROM t').get().x !== 1) throw new Error('sqlite self-test failed');
  d.close();
  require('node-pty');
"
# Inner bash: a crash is reported into the log (exit 139) instead of on the screen.
probe() { bash -c 'node -e "$1"; exit $?' _ "$JS" >/tmp/mp-native.log 2>&1; }

probe && exit 0
rc=$?
[ "$rc" -ge 128 ] && echo "Native modules crashed under Node $(node -v) (signal $((rc - 128)))." >>/tmp/mp-native.log
if [ "${1:-}" != --fix ]; then tail -5 /tmp/mp-native.log >&2; exit 1; fi

echo "  Rebuilding native modules for Node $(node -v) (1-3 minutes)..."
: > /tmp/mp-native-build.log
# better-sqlite3 13 ships a ready-made binary and "gypfile": false, so npm rebuild never compiles it.
# Its own build script compiles from source into build/Release, which it then prefers over the bundled one.
( cd node_modules/better-sqlite3 && npm run build-release ) >>/tmp/mp-native-build.log 2>&1
npm rebuild node-pty >>/tmp/mp-native-build.log 2>&1
probe && exit 0
# Compiling did not help (or no compiler): start again from a clean copy of the packages.
echo "  Reinstalling packages..."
rm -rf node_modules/better-sqlite3/build
npm ci --omit=dev --no-audit --no-fund >>/tmp/mp-native-build.log 2>&1
probe && exit 0
tail -15 /tmp/mp-native-build.log >&2
tail -5 /tmp/mp-native.log >&2
exit 1
