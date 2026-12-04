#!/usr/bin/env bash
# Bring the sandbox Stripe bridge up or down: the allowlisted CLI proxy on loopback and
# a quick Cloudflare Tunnel in front of it. The Worker deployed in the ALGD Tests
# sandbox needs `STRIPE_API=<tunnel url>` and `STRIPE_SECRET_KEY=<the proxy token>`; this
# script writes both values to .sandbox/ with mode 0600 and never prints the token.
#
#   tools/sandbox-tunnel.sh up     start; print the tunnel URL and the deploy command
#   tools/sandbox-tunnel.sh down   stop both; no public endpoint remains
#   tools/sandbox-tunnel.sh status
#
# The production Worker does not use this: Adam gives it a real Stripe secret key and
# leaves STRIPE_API empty.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
state="$root/.sandbox"
mkdir -p "$state"
chmod 700 "$state"

alive() {
  local file="$1"
  [ -s "$file" ] && kill -0 "$(cat "$file")" 2>/dev/null
}

stop_one() {
  local name="$1" file="$state/$1.pid"
  if [ ! -s "$file" ]; then
    return 0
  fi
  local pid
  pid="$(cat "$file")"
  # setsid made the child its own group leader, so this takes its children too.
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
  rm -f "$file"
  echo "stopped $name"
}

case "${1:-}" in
  up)
    if alive "$state/proxy.pid" && [ -s "$state/tunnel-url" ]; then
      echo "already up"
      echo "tunnel: $(cat "$state/tunnel-url")"
      exit 0
    fi
    stop_one proxy
    stop_one tunnel
    if [ ! -s "$state/proxy-token" ]; then
      (umask 077; openssl rand -hex 24 > "$state/proxy-token")
    fi
    chmod 600 "$state/proxy-token"
    (
      cd "$root"
      PROXY_TOKEN="$(cat "$state/proxy-token")" \
        setsid bash -c 'exec node tools/stripe-proxy.mjs' >"$state/proxy.log" 2>&1 &
      echo $! > "$state/proxy.pid"
    )
    for _ in $(seq 1 50); do
      code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:12111/v1/account || true)"
      [ "$code" = "401" ] && break
      sleep 0.2
    done
    if [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:12111/v1/account || true)" != "401" ]; then
      echo "the proxy did not start; see $state/proxy.log" >&2
      stop_one proxy
      exit 1
    fi
    setsid bash -c 'exec cloudflared tunnel --url http://127.0.0.1:12111 --no-autoupdate' \
      >"$state/tunnel.log" 2>&1 &
    echo $! > "$state/tunnel.pid"
    URL=""
    for _ in $(seq 1 60); do
      URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$state/tunnel.log" | head -1 || true)"
      [ -n "$URL" ] && break
      sleep 1
    done
    if [ -z "$URL" ]; then
      echo "the tunnel did not produce a URL; see $state/tunnel.log" >&2
      stop_one tunnel
      stop_one proxy
      exit 1
    fi
    printf '%s\n' "$URL" > "$state/tunnel-url"
    echo "tunnel: $URL"
    echo "worker vars: STRIPE_API=$URL"
    echo "worker secret: npx wrangler secret put STRIPE_SECRET_KEY < $state/proxy-token"
    echo "token file: $state/proxy-token (mode 600; not printed)"
    ;;
  down)
    stop_one tunnel
    stop_one proxy
    rm -f "$state/tunnel-url"
    if pgrep -af 'tools/stripe-proxy.mjs' >/dev/null 2>&1; then
      echo "warning: a stripe-proxy process is still present" >&2
      pgrep -af 'tools/stripe-proxy.mjs' >&2 || true
    fi
    ;;
  status)
    for name in proxy tunnel; do
      if alive "$state/$name.pid"; then
        echo "$name: running (pid $(cat "$state/$name.pid"))"
      else
        echo "$name: stopped"
      fi
    done
    [ -s "$state/tunnel-url" ] && echo "tunnel url: $(cat "$state/tunnel-url")"
    ;;
  *)
    echo "usage: $0 up|down|status" >&2
    exit 2
    ;;
esac
