#!/bin/bash
# usage: run.sh <csp|plain> script.js [args]   — starts a static server for the call, runs the test, stops it
MODE=$1; shift
ROOT=/home/claude/folio
export NODE_PATH=$(npm root -g)
CSP="default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; child-src 'self' blob:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
if [ "$MODE" = csp ] || [ "$MODE" = apk ]; then
  if [ "$MODE" = apk ]; then rm -rf /tmp/apkx && mkdir -p /tmp/apkx && unzip -q $ROOT/dist/CyberHayatBasirah.apk "assets/www/*" -d /tmp/apkx; else rm -rf /tmp/apkx && mkdir -p /tmp/apkx/assets && cp -r $ROOT/web /tmp/apkx/assets/www; fi
  node $ROOT/tools/test/csp_server.js "$CSP" & PID=$!
  PORT=8766
else
  python3 -m http.server 8765 --directory $ROOT/web >/dev/null 2>&1 & PID=$!
  PORT=8765
fi
sleep 1.5
SCRIPT=$1; shift
sed "s#8765#$PORT#g" $ROOT/tools/test/$SCRIPT > $ROOT/tools/test/_run_$SCRIPT
node $ROOT/tools/test/_run_$SCRIPT "$PORT" "$@"; RC=$?
rm -f $ROOT/tools/test/_run_$SCRIPT
kill $PID 2>/dev/null
exit $RC
