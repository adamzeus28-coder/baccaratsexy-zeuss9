#!/usr/bin/env bash
# Chay worker + cloudflared quick tunnel (trycloudflare) voi auto-retry & http2
set -e
cd "$(dirname "$0")"

export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
PORT="${PORT:-8000}"
REFRESH="${REFRESH:-60}"
export TUNNEL_PROTOCOL="${TUNNEL_PROTOCOL:-http2}"

if [ ! -x ./cloudflared ] && ! command -v cloudflared >/dev/null 2>&1; then
  echo "Chua co cloudflared, dang tai..."
  ARCH="amd64"
  case "$(uname -m)" in
    aarch64|arm64) ARCH="arm64" ;;
  esac
  curl -fsSL -o cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}"
  chmod +x cloudflared
fi

exec node worker.js --serve "$PORT" --tunnel --refresh "$REFRESH"
