#!/usr/bin/env bash
# Starts the netsec-edge listener in Docker. It receives the gateway's firewall log (syslog,
# UDP 5514) and serves it live to the Defender tab (TCP 5515).
#
#   GATEWAY=192.168.1.1 ./run.sh
#
# GATEWAY is the address of the UniFi gateway: only log lines from it are read.
#
# Optional:
#   APP=/opt/netsec-edge   folder holding listener.cjs (default: ../listener-dist). The record
#                          is kept in its data/ folder.
#   RUN_AS=1000:1000       user and group the listener runs as (default: you, or "nobody"
#                          when you are root). It never needs to be root.
#   TZ=Europe/Berlin       time zone for the times in its own log
#   NAME=netsec-edge       container name
#   SYSLOG_PORT=5514  WS_PORT=5515
#   DRY_RUN=1              print the docker command without running it
set -eu

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATEWAY="${GATEWAY:?Set GATEWAY to the address of your UniFi gateway, for example: GATEWAY=192.168.1.1 ./run.sh}"
APP="${APP:-$HERE/../listener-dist}"
NAME="${NAME:-netsec-edge}"
[ -f "$APP/listener.cjs" ] || { echo "listener.cjs is not in $APP" >&2; exit 1; }
APP="$(cd "$APP" && pwd)"
if [ -z "${RUN_AS:-}" ]; then
  if [ "$(id -u)" -eq 0 ]; then RUN_AS="$(id -u nobody 2>/dev/null || echo 65534):$(id -g nobody 2>/dev/null || echo 65534)"
  else RUN_AS="$(id -u):$(id -g)"; fi
fi

set -- docker run -d --name "$NAME" --restart unless-stopped --network host --memory 128m --cpus 0.5 \
  --user "$RUN_AS" --read-only --tmpfs /tmp:rw,noexec,nosuid,size=8m --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 64 \
  -e "SYSLOG_PORT=${SYSLOG_PORT:-5514}" -e "SYSLOG_ALLOW=$GATEWAY" -e "WS_PORT=${WS_PORT:-5515}" -e DATA_DIR=/app/data \
  -e "TZ=${TZ:-Etc/UTC}" -v "$APP:/app:ro" -v "$APP/data:/app/data" -w /app \
  node:22-alpine node --max-old-space-size=80 listener.cjs

if [ -n "${DRY_RUN:-}" ]; then printf '%s ' "$@"; echo; exit 0; fi
mkdir -p "$APP/data"
chown "$RUN_AS" "$APP/data" 2>/dev/null || echo "Note: could not give $APP/data to $RUN_AS. The listener must be able to write there."
"$@"
echo "Started. Check it with:  curl http://127.0.0.1:${WS_PORT:-5515}/status"
