#!/usr/bin/env bash
# Restart AETHER (paper mode) + public HTTPS tunnel.
# Cloudflare quick tunnels and localhost.run are unreachable from this box
# (non-HTTP protocols are dropped by egress), so hostc (WebSocket over 443) is used.
set -u
cd "$(dirname "$0")"
APP=/workspace/aether-app
HOSTC=/workspace/tools/node_modules/hostc/dist/hostc.mjs

# stop previous instances started by this script / earlier runs
if [ -f server.pid ]; then kill "$(cat server.pid)" 2>/dev/null; fi
pkill -f "node dist/server/index.js" 2>/dev/null
if [ -f tunnel.pid ]; then kill "$(cat tunnel.pid)" 2>/dev/null; fi
pkill -f "hostc/dist/hostc.mjs 8787" 2>/dev/null
sleep 1

if [ ! -s .access_token ]; then umask 077; openssl rand -hex 16 > .access_token; fi
chmod 600 .access_token
[ -f dist/server/index.js ] || npm run build >/dev/null 2>&1

# paper mode only: make sure no exchange keys / live flag leak in
unset EXCHANGE_API_KEY EXCHANGE_API_SECRET EXCHANGE_API_PASSWORD LIVE_TRADING_ENABLED
HOST=0.0.0.0 PORT=8787 ACCESS_TOKEN="$(cat .access_token)" setsid nohup npm start > server.log 2>&1 < /dev/null &
echo $! > server.pid

: > tunnel.log
setsid nohup node "$HOSTC" 8787 > tunnel.log 2>&1 < /dev/null &
echo $! > tunnel.pid

URL=""
for i in $(seq 1 30); do
  URL=$(grep -oE 'https://[a-z0-9]+\.hostc\.app' tunnel.log | head -1)
  [ -n "$URL" ] && break
  sleep 1
done
sleep 3
if [ -z "$URL" ]; then echo "Tunnel URL not found, see tunnel.log"; exit 1; fi
echo "Server PID: $(pgrep -f 'node dist/server/index.js' | head -1)   Tunnel PID: $(cat tunnel.pid)"
echo "Link: $URL/?token=$(cat .access_token)"
