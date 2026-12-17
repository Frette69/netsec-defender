#!/usr/bin/env bash
# netsec-defender installer.
#
#   ./install.sh /path/to/homeassistant/config [options]
#
# Copies the two cards, the five scripts and the packages into a Home Assistant configuration
# folder and writes the secrets the package needs. It changes nothing outside that folder,
# keeps a dated copy of every file of yours it replaces, never overwrites netsec_response.yaml,
# and can be run again after an update. It does not restart Home Assistant.
#
# Options:
#   --vpn URL    also install the VPN sensor, reading qBittorrent at URL (http://192.168.1.10:8080)
#   --new-key    ask for the UniFi API key again and replace the stored one
#   --no-key     do not ask for the API key (add unifi_api_key to secrets.yaml yourself)
#   --no-test    do not test the connection to the gateway afterwards
#   --force      install even though configuration.yaml already defines the sensors itself
#   -h, --help   this text
set -u

usage() { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; }
say()  { printf '%s\n' "$*"; }
todo() { TODO="${TODO}
  * $*"; }
die()  { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

CONF=""; ASK_KEY=1; NEW_KEY=0; TEST=1; FORCE=0; VPN_URL=""; TODO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --vpn)      shift; VPN_URL="${1:-}"; [ -n "$VPN_URL" ] || die "--vpn needs an address, like http://192.168.1.10:8080" ;;
    --vpn=*)    VPN_URL="${1#--vpn=}" ;;
    --new-key)  NEW_KEY=1 ;;
    --no-key)   ASK_KEY=0 ;;
    --no-test)  TEST=0 ;;
    --force)    FORCE=1 ;;
    -h|--help)  usage; exit 0 ;;
    -*)         usage; die "unknown option $1" ;;
    *)          CONF="$1" ;;
  esac
  shift
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -z "$CONF" ]; then
  for d in /config /homeassistant; do [ -f "$d/configuration.yaml" ] && { CONF="$d"; break; }; done
fi
[ -n "$CONF" ] || { usage; die "give the folder that holds configuration.yaml"; }
CONF="${CONF%/}"
[ -f "$CONF/configuration.yaml" ] || die "$CONF has no configuration.yaml. Is this the Home Assistant configuration folder?"
[ -w "$CONF" ] || die "$CONF cannot be written to. Run this as a user who may change it (often root)."
for f in dist/netsec-defender.js dist/netsec-flow.js dist/LICENSES.txt homeassistant/netsec_flows.py \
         homeassistant/packages/netsec_defender.yaml homeassistant/packages/netsec_response.yaml; do
  [ -f "$HERE/$f" ] || die "$f is missing. Run install.sh from a complete copy of the repository."
done
if [ -n "$VPN_URL" ]; then
  printf '%s' "$VPN_URL" | grep -Eq '^http://[A-Za-z0-9._-]+(:[0-9]{1,5})?$' \
    || die "--vpn takes a plain http address on your network, like http://192.168.1.10:8080"
fi
if [ "$FORCE" -eq 0 ] && grep -q 'unique_id: netsec_' "$CONF/configuration.yaml"; then
  die "configuration.yaml already defines the netsec sensors itself. The package would define them a second
time. Remove those blocks from configuration.yaml first (the package replaces them), or use --force."
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
OWNER="$(stat -c '%u:%g' "$CONF/configuration.yaml" 2>/dev/null || true)"
own() { [ -n "$OWNER" ] && chown -R "$OWNER" "$@" 2>/dev/null; return 0; }   # same owner as the rest of the folder
put() {   # put <source> <target>: copy; a different file already there is kept under a dated name
  if [ -f "$2" ]; then
    cmp -s "$1" "$2" && return 0
    cp -p "$2" "$2.bak-$STAMP" || die "could not keep a copy of $2"
    say "  kept your old $(basename "$2") as $(basename "$2").bak-$STAMP"
  fi
  cp "$1" "$2" || die "could not write $2"
  own "$2"
}

say "Installing netsec-defender into $CONF"

# ---- 1. the cards ---------------------------------------------------------------------------
W="$CONF/www/netsec-defender"
[ -d "$CONF/www" ] || NEW_WWW=1
mkdir -p "$W/models" "$W/fonts" "$W/audio" || die "could not create $W"
for f in netsec-defender.js netsec-flow.js; do
  rm -f "$W/$f.gz"                      # an old compressed copy would be served in place of the new file
  cp "$HERE/dist/$f" "$W/$f" || die "could not write $W/$f"
  # -n leaves the time out of the compressed copy, so the same file always gives the same copy
  gzip -9 -n -c "$W/$f" > "$W/$f.gz" 2>/dev/null || gzip -9 -c "$W/$f" > "$W/$f.gz" || rm -f "$W/$f.gz"
done
cp "$HERE"/dist/models/*.glb "$W/models/" && cp "$HERE"/dist/fonts/*.woff2 "$W/fonts/" \
  && cp "$HERE"/dist/audio/*.mp3 "$W/audio/" && cp "$HERE/dist/LICENSES.txt" "$W/" || die "could not copy the cards' files"
[ -n "${NEW_WWW:-}" ] && own "$CONF/www" || own "$W"
say "  cards: www/netsec-defender/"

# ---- 2. the scripts -------------------------------------------------------------------------
for f in netsec_flows.py netsec_edge.py netsec_lookup.py netsec_veins.py netsec_vpn.py; do
  put "$HERE/homeassistant/$f" "$CONF/$f"
done
say "  scripts: netsec_flows.py, netsec_edge.py, netsec_lookup.py, netsec_veins.py, netsec_vpn.py"

# ---- 3. the packages ------------------------------------------------------------------------
PKG_LINE="$(grep -E '^[[:space:]]+packages:' "$CONF/configuration.yaml" | head -1)"
PKG_DIR="packages"; PKG_OK=1
if [ -n "$PKG_LINE" ]; then
  KIND="$(printf '%s\n' "$PKG_LINE" | sed -nE 's/^[[:space:]]+packages:[[:space:]]*!include_dir_(merge_named|named)[[:space:]]+([^[:space:]#]+).*/\1/p')"
  DIR="$(printf '%s\n' "$PKG_LINE" | sed -nE 's/^[[:space:]]+packages:[[:space:]]*!include_dir_(merge_named|named)[[:space:]]+([^[:space:]#]+).*/\2/p')"
  if [ "$KIND" = "named" ] && [ -n "$DIR" ]; then
    PKG_DIR="${DIR%/}"
  else
    PKG_OK=0
    todo "configuration.yaml lists its packages in a way this installer does not fill in. The two files are in
    $PKG_DIR/ ; add them to your packages yourself, for example:
        packages:
          netsec_defender: !include packages/netsec_defender.yaml
          netsec_response: !include packages/netsec_response.yaml"
  fi
elif grep -Eq '^homeassistant:[[:space:]]*(#.*)?$' "$CONF/configuration.yaml"; then
  cp -p "$CONF/configuration.yaml" "$CONF/configuration.yaml.bak-$STAMP" || die "could not keep a copy of configuration.yaml"
  awk '{ print } !done && /^homeassistant:[[:space:]]*(#.*)?$/ { print "  packages: !include_dir_named packages"; done = 1 }' \
    "$CONF/configuration.yaml.bak-$STAMP" > "$CONF/.netsec_conf.$$" && cat "$CONF/.netsec_conf.$$" > "$CONF/configuration.yaml"
  rm -f "$CONF/.netsec_conf.$$"
  grep -Eq '^  packages: !include_dir_named packages' "$CONF/configuration.yaml" \
    || { cp -p "$CONF/configuration.yaml.bak-$STAMP" "$CONF/configuration.yaml"; die "could not add the packages line to configuration.yaml (it was left as it was)"; }
  say "  configuration.yaml: added 'packages: !include_dir_named packages' under homeassistant: (old file kept as configuration.yaml.bak-$STAMP)"
elif grep -Eq '^homeassistant:' "$CONF/configuration.yaml"; then
  PKG_OK=0
  todo "add this line under 'homeassistant:' in configuration.yaml:
        packages: !include_dir_named packages"
else
  cp -p "$CONF/configuration.yaml" "$CONF/configuration.yaml.bak-$STAMP" || die "could not keep a copy of configuration.yaml"
  printf '\n# netsec-defender (added by install.sh)\nhomeassistant:\n  packages: !include_dir_named packages\n' >> "$CONF/configuration.yaml"
  say "  configuration.yaml: added a homeassistant: block that loads packages (old file kept as configuration.yaml.bak-$STAMP)"
fi
case "$PKG_DIR" in /*) P="$PKG_DIR" ;; *) P="$CONF/$PKG_DIR" ;; esac
mkdir -p "$P" || die "could not create $P"
put "$HERE/homeassistant/packages/netsec_defender.yaml" "$P/netsec_defender.yaml"
if [ -f "$P/netsec_response.yaml" ]; then
  say "  packages: netsec_defender.yaml (netsec_response.yaml is yours and was left alone)"
else
  cp "$HERE/homeassistant/packages/netsec_response.yaml" "$P/netsec_response.yaml" && own "$P/netsec_response.yaml"
  say "  packages: netsec_defender.yaml, netsec_response.yaml"
fi
if [ -n "$VPN_URL" ]; then
  TMP_VPN="$P/.netsec_vpn.$$"
  sed "s|http://192.168.1.10:8080|$VPN_URL|" "$HERE/homeassistant/optional/netsec_vpn.yaml" > "$TMP_VPN" || die "could not write the VPN package"
  put "$TMP_VPN" "$P/netsec_vpn.yaml"; rm -f "$TMP_VPN"
  say "  packages: netsec_vpn.yaml (qBittorrent at $VPN_URL)"
fi
own "$P"

# ---- 4. the secrets -------------------------------------------------------------------------
S="$CONF/secrets.yaml"
if [ ! -f "$S" ]; then : > "$S" && chmod 600 "$S" && own "$S"; fi
has() { grep -q "^$1:" "$S"; }
add() { [ -s "$S" ] && [ -n "$(tail -c1 "$S")" ] && printf '\n' >> "$S"; printf '%s: %s\n' "$1" "$2" >> "$S"; }
rand() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
for n in netsec_webhook_threat netsec_webhook_honeypot netsec_webhook_log; do
  if ! has "$n"; then
    R="$(rand)"; [ "${#R}" -eq 48 ] || die "could not make a random webhook address"
    add "$n" "$R"; say "  secrets.yaml: $n added"
  fi
done
if { ! has unifi_api_key && [ "$ASK_KEY" -eq 1 ]; } || [ "$NEW_KEY" -eq 1 ]; then
  if [ -t 0 ]; then
    printf 'Paste the UniFi API key and press Enter (nothing shows while you paste): '
    read -r -s KEY; echo
    KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
    if [ -z "$KEY" ]; then
      say "  no key given: secrets.yaml was not changed"
    elif has unifi_api_key; then
      ESC="$(printf '%s' "$KEY" | sed 's/[&|\\]/\\&/g')"
      sed -i "s|^unifi_api_key:.*|unifi_api_key: $ESC|" "$S" && say "  secrets.yaml: API key replaced"
    else
      add unifi_api_key "$KEY"; say "  secrets.yaml: API key added"
    fi
    unset KEY ESC
  else
    say "  not asking for the API key: this is not a terminal"
  fi
fi
if ! has unifi_host && [ -t 0 ] && [ "$ASK_KEY" -eq 1 ]; then
  printf "The gateway's address on your network [192.168.1.1]: "
  read -r GW
  GW="$(printf '%s' "$GW" | tr -d '[:space:]')"
  if [ -n "$GW" ] && [ "$GW" != "192.168.1.1" ]; then
    if printf '%s' "$GW" | grep -Eq '^[A-Za-z0-9._-]+$'; then add unifi_host "$GW"; say "  secrets.yaml: unifi_host added"
    else say "  that does not look like an address: left at 192.168.1.1 (add unifi_host to secrets.yaml yourself)"; fi
  fi
fi
has unifi_api_key || todo "add the gateway's API key to secrets.yaml (docs/UNIFI.md):
        unifi_api_key: <key>"

# ---- 5. things only you can see -------------------------------------------------------------
if [ -f "$CONF/.storage/core.config_entries" ] && ! grep -q '"domain": *"mqtt"' "$CONF/.storage/core.config_entries"; then
  todo "set up the MQTT integration (Settings > Devices & services). The event list and the three
    totals are kept as MQTT sensors and stay empty without it."
fi

# ---- 6. ask the gateway once, where Home Assistant itself would ------------------------------
if [ "$TEST" -eq 1 ] && has unifi_api_key; then
  REAL="$(readlink -f "$CONF" 2>/dev/null || printf '%s' "$CONF")"; RUN=""
  if [ "$REAL" = "/config" ] && command -v python3 >/dev/null 2>&1; then
    RUN="python3"
  elif command -v docker >/dev/null 2>&1; then
    for id in $(docker ps -q 2>/dev/null); do
      SRC="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' "$id" 2>/dev/null)"
      if [ -n "$SRC" ] && [ "$(readlink -f "$SRC" 2>/dev/null)" = "$REAL" ]; then RUN="docker exec $id python3"; break; fi
    done
  fi
  if [ -n "$RUN" ]; then
    say "Asking the gateway for a day of traffic (the first time can take a minute)..."
    ERR="$($RUN /config/netsec_flows.py 2>&1 >/dev/null)"; RC=$?
    if [ "$RC" -eq 0 ]; then
      say "  the gateway answered."
    else
      say "  the gateway did not answer as expected:"
      printf '%s\n' "$ERR" | tail -4 | sed 's/^/    /'
      todo "check the API key and the gateway's address (unifi_host in secrets.yaml), then run install.sh again.
    docs/TROUBLESHOOTING.md lists the usual causes."
    fi
  else
    say "  (not testing the gateway from here: Home Assistant's own Python was not found. The Flow tab shows within five minutes of the restart whether it works.)"
  fi
fi

# ---- what is left ---------------------------------------------------------------------------
V_DEF="$(sed -n 's/^defender=//p' "$HERE/dist/VERSIONS" 2>/dev/null)"; V_FLOW="$(sed -n 's/^flow=//p' "$HERE/dist/VERSIONS" 2>/dev/null)"
[ -n "$V_DEF" ] || V_DEF="$(cksum < "$HERE/dist/netsec-defender.js" | cut -d' ' -f1)"
[ -n "$V_FLOW" ] || V_FLOW="$(cksum < "$HERE/dist/netsec-flow.js" | cut -d' ' -f1)"
hook() { sed -n "s/^$1:[[:space:]]*//p" "$S" | head -1; }
cat <<EOF

Installed. What is left to do:

 1. Restart Home Assistant.

 2. Add the two cards as dashboard resources (Settings > Dashboards > three dots > Resources,
    type "JavaScript module"):
        /local/netsec-defender/netsec-defender.js?v=$V_DEF
        /local/netsec-defender/netsec-flow.js?v=$V_FLOW
    After an update, change the number after ?v= so browsers fetch the new file.

 3. Add the two tabs: paste homeassistant/dashboard-views.yaml into a dashboard
    (Edit > three dots > Raw configuration editor, under "views:").

 4. On the gateway (docs/UNIFI.md): send its log to the listener, and create the three alarms
    that call these addresses. Replace HOME-ASSISTANT with its address on your network.
    Treat them like passwords:
        threats        http://HOME-ASSISTANT:8123/api/webhook/$(hook netsec_webhook_threat)
        honeypot hits  http://HOME-ASSISTANT:8123/api/webhook/$(hook netsec_webhook_honeypot)
        every event    http://HOME-ASSISTANT:8123/api/webhook/$(hook netsec_webhook_log)

 5. Start the listener if it is not running yet (docs/INSTALL.md).
EOF
if [ -n "$TODO" ]; then
  printf '\nNeeds your attention first:%s\n' "$TODO"
fi
[ "$PKG_OK" -eq 1 ] || exit 3
exit 0
