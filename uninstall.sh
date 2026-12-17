#!/usr/bin/env bash
# netsec-defender uninstaller.
#
#   ./uninstall.sh /path/to/homeassistant/config [--purge] [--yes]
#
# Removes what install.sh put into the configuration folder: the cards, the five scripts and
# the packages netsec_defender.yaml and netsec_vpn.yaml. Your own netsec_response.yaml, the
# recorded data and the lines in secrets.yaml stay unless you add --purge.
# It does not restart Home Assistant and touches nothing outside that folder.
#
#   --purge   also remove netsec_response.yaml, the data files (/config/.netsec_*) and the
#             netsec_webhook_* lines in secrets.yaml (unifi_api_key and unifi_host are left
#             for you: other things may use them)
#   --yes     do not ask before removing
set -u

CONF=""; PURGE=0; YES=0
for a in "$@"; do
  case "$a" in
    --purge) PURGE=1 ;;
    --yes) YES=1 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unknown option $a" >&2; exit 2 ;;
    *) CONF="${a%/}" ;;
  esac
done
[ -n "$CONF" ] && [ -f "$CONF/configuration.yaml" ] || { echo "Give the folder that holds configuration.yaml." >&2; exit 1; }

PKG_DIR="$(sed -nE 's/^[[:space:]]+packages:[[:space:]]*!include_dir_named[[:space:]]+([^[:space:]#]+).*/\1/p' "$CONF/configuration.yaml" | head -1)"
PKG_DIR="${PKG_DIR%/}"; [ -n "$PKG_DIR" ] || PKG_DIR="packages"
case "$PKG_DIR" in /*) P="$PKG_DIR" ;; *) P="$CONF/$PKG_DIR" ;; esac

LIST="$CONF/www/netsec-defender"
for f in netsec_flows.py netsec_edge.py netsec_lookup.py netsec_veins.py netsec_vpn.py; do LIST="$LIST
$CONF/$f"; done
LIST="$LIST
$P/netsec_defender.yaml
$P/netsec_vpn.yaml"
if [ "$PURGE" -eq 1 ]; then
  LIST="$LIST
$P/netsec_response.yaml"
  for f in "$CONF"/.netsec_*; do [ -e "$f" ] && LIST="$LIST
$f"; done
fi

echo "This removes, where present:"
printf '%s\n' "$LIST" | sed 's/^/  /'
[ "$PURGE" -eq 1 ] && echo "  the netsec_webhook_* lines in $CONF/secrets.yaml"
if [ "$YES" -eq 0 ]; then
  printf 'Go ahead? [y/N] '
  read -r A
  case "$A" in y|Y|yes|YES) ;; *) echo "Nothing removed."; exit 0 ;; esac
fi

printf '%s\n' "$LIST" | while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in "$CONF"/*|"$P"/*) [ -e "$f" ] && rm -rf -- "$f" && echo "removed $f" ;; esac
done
if [ "$PURGE" -eq 1 ] && [ -f "$CONF/secrets.yaml" ]; then
  cp -p "$CONF/secrets.yaml" "$CONF/secrets.yaml.bak-$(date +%Y%m%d-%H%M%S)" \
    && sed -i '/^netsec_webhook_\(threat\|honeypot\|log\):/d' "$CONF/secrets.yaml" \
    && echo "removed the netsec_webhook_* lines from secrets.yaml (a dated copy of the old file is beside it)"
fi

cat <<'EOF'

Left for you:
  * Restart Home Assistant.
  * Remove the two dashboard resources and the Defender and Flow tabs.
  * The four MQTT sensors stay until their definitions are cleared on the broker. Publish an
    empty retained message to each of:
        homeassistant/sensor/netsec/events/config
        homeassistant/sensor/netsec/threats_total/config
        homeassistant/sensor/netsec/honeypot_total/config
        homeassistant/sensor/netsec/logins_total/config
  * On the gateway: delete the three alarms and the API key, and switch the syslog export off.
  * Stop the listener:  docker rm -f netsec-edge
  * Dated copies (*.bak-*) of files that install.sh replaced are still in the folder.
EOF
