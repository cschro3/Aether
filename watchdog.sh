#!/usr/bin/env bash
# Keeps AETHER server + hostc tunnel alive; writes current public link to current_link.txt
cd /workspace/aether-app
HOSTC=/workspace/tools/node_modules/hostc/dist/hostc.mjs
start_tunnel() {
  [ -f tunnel.pid ] && kill "$(cat tunnel.pid)" 2>/dev/null
  pkill -f "hostc/dist/hostc.mjs 8787" 2>/dev/null; sleep 1
  : > tunnel.log
  setsid nohup node "$HOSTC" 8787 > tunnel.log 2>&1 < /dev/null &
  echo $! > tunnel.pid
  for i in $(seq 1 30); do grep -qE 'https://[a-z0-9]+\.hostc\.app' tunnel.log && break; sleep 1; done
}
while true; do
  if ! curl -sf -m 3 http://127.0.0.1:8099/health >/dev/null; then
    echo "$(date '+%F %T') qwen down, restarting" >> watchdog.log
    ( cd /workspace/qwen/llama-b13378 && setsid nohup ./llama-server -m /workspace/qwen/qwen2.5-0.5b-instruct-q4_k_m.gguf --host 127.0.0.1 --port 8099 -c 2048 -t 4 --alias qwen2.5-0.5b-instruct >> /workspace/qwen/server.log 2>&1 < /dev/null & )
  fi
  if ! curl -s -o /dev/null -m 5 http://127.0.0.1:8787/; then
    echo "$(date '+%F %T') server down, restarting" >> watchdog.log
    ( unset EXCHANGE_API_KEY EXCHANGE_API_SECRET LIVE_TRADING_ENABLED
      HOST=0.0.0.0 PORT=8787 ACCESS_TOKEN="$(cat .access_token)" setsid nohup npm start >> server.log 2>&1 < /dev/null & )
    sleep 15
  fi
  U=$(grep -oE 'https://[a-z0-9]+\.hostc\.app' tunnel.log 2>/dev/null | head -1)
  code=000; [ -n "$U" ] && code=$(curl -s -o /dev/null -m 10 -w "%{http_code}" "$U/?token=$(cat .access_token)")
  if [ "$code" != "302" ] && [ "$code" != "200" ]; then
    sleep 10
    code=000; [ -n "$U" ] && code=$(curl -s -o /dev/null -m 10 -w "%{http_code}" "$U/?token=$(cat .access_token)")
    if [ "$code" != "302" ] && [ "$code" != "200" ]; then
      echo "$(date '+%F %T') tunnel $U returned $code, restarting" >> watchdog.log
      start_tunnel
      U=$(grep -oE 'https://[a-z0-9]+\.hostc\.app' tunnel.log | head -1)
    fi
  fi
  [ -n "$U" ] && echo "$U/?token=$(cat .access_token)" > current_link.txt.tmp && mv current_link.txt.tmp current_link.txt
  sleep 60
done
