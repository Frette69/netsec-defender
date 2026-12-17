# Installing netsec-defender

Allow about half an hour. You will work in four places: a terminal on the machine that holds
Home Assistant's configuration, Home Assistant itself, the UniFi Network application, and a
Docker host for the listener.

Where the examples say `/path/to/config`, use the folder that holds your `configuration.yaml`.

| Installation | The configuration folder |
| --- | --- |
| Home Assistant Container | Whatever you mapped to `/config` in the container, for example `/srv/homeassistant` |
| Home Assistant OS | `/config` (or `/homeassistant`) from the Terminal & SSH add-on. Not tried: see the note at the end |
| Home Assistant Core | Usually `~/.homeassistant`. The package and the scripts expect the configuration at `/config`, so make `/config` a symbolic link to that folder first. Not tried |

## 1. Before you start

- The **MQTT integration** must be set up in Home Assistant (Settings > Devices & services).
  Any broker will do.
- Make an **API key** on the gateway: [UNIFI.md, step 1](UNIFI.md#1-an-api-key). Keep it at
  hand; the installer asks for it.
- Know the gateway's address on your network (often `192.168.1.1`) and Home Assistant's.

## 2. Get the files and run the installer

On the machine that holds the configuration folder:

```sh
git clone <this repository's address> netsec-defender
cd netsec-defender
./install.sh /path/to/config
```

Run it as a user who may write to that folder (often root). It asks for the API key without
showing it, and for the gateway's address.

What it does, all inside the configuration folder:

| It writes | What that is |
| --- | --- |
| `www/netsec-defender/` | The two cards with their models, fonts and audio. Code only |
| `netsec_flows.py`, `netsec_edge.py`, `netsec_lookup.py`, `netsec_veins.py`, `netsec_vpn.py` | The scripts Home Assistant runs to read the gateway and the listener |
| `packages/netsec_defender.yaml` | Four sensors, one shell command, two helpers, four automations and one script |
| `packages/netsec_response.yaml` | The script that decides what your house does about an alert. Yours to change; an update never overwrites it |
| `secrets.yaml` | Adds `unifi_api_key`, three random `netsec_webhook_*` values and, when the gateway is not at 192.168.1.1, `unifi_host` |
| `configuration.yaml` | Adds `packages: !include_dir_named packages` under `homeassistant:`, when no packages line is there yet |

It keeps a dated copy (`.bak-<date>`) of every file of yours that it changes, and stops
without copying anything when `configuration.yaml` already defines these sensors itself.

When it can find Home Assistant's own Python (inside the container, or through `docker exec`)
it asks the gateway once for a day of traffic, so a wrong key or address shows up now and not
after the restart.

Options:

| Option | Effect |
| --- | --- |
| `--vpn http://192.168.1.10:8080` | Also install the VPN sensor, reading qBittorrent at that address (step 8) |
| `--new-key` | Ask for the API key again and replace the stored one |
| `--no-key` | Do not ask for the key; add `unifi_api_key` to `secrets.yaml` yourself |
| `--no-test` | Do not ask the gateway anything |
| `--force` | Install even though `configuration.yaml` already defines the sensors |

At the end it prints the two resource addresses and the three webhook addresses you need in
the next steps. Running it again prints them again.

## 3. Restart Home Assistant

After the restart, in Developer tools > States:

| Entity | Should read |
| --- | --- |
| `sensor.network_flows` | A number of bytes, within five minutes |
| `sensor.network_security_lookup` | A time, after the first five-minute check |
| `sensor.netsec_events` | `unknown` until the first event. It appears a moment after start |
| `sensor.network_edge` | A time. Its `live` attribute says the listener is not answering until step 5 is done |

If `sensor.network_flows` stays `unknown`, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## 4. Add the cards and the tabs

1. Settings > Dashboards > three dots (top right) > Resources > Add resource. Add both, as
   "JavaScript module", with the version numbers the installer printed:

   ```
   /local/netsec-defender/netsec-defender.js?v=1.6.1
   /local/netsec-defender/netsec-flow.js?v=1.1.3
   ```

2. Make a dashboard (Settings > Dashboards > Add dashboard) and tick "Admin only": the tabs
   show what every device on your network does.
3. Open it, Edit > three dots > Raw configuration editor, and paste the contents of
   [`homeassistant/dashboard-views.yaml`](../homeassistant/dashboard-views.yaml) under
   `views:`.

The Flow tab works now. The Defender tab shows region blocks and let-in traffic, and says the
live feed is missing.

## 5. Start the listener

The listener is one small container (Node, 128 MB limit, no login, no secrets) that receives
the gateway's firewall log and keeps a rolling 24-hour record of it.

On a Docker host, ideally the machine Home Assistant runs on:

```sh
sudo mkdir -p /opt/netsec-edge
sudo cp listener-dist/listener.cjs /opt/netsec-edge/
sudo APP=/opt/netsec-edge GATEWAY=192.168.1.1 listener/run.sh
curl http://127.0.0.1:5515/status
```

`GATEWAY` is the gateway's address: log lines from anywhere else are not read. The listener
uses UDP port 5514 (the log, from the gateway) and TCP port 5515 (the tab and Home Assistant,
from your network). `listener/run.sh` lists its other settings; `DRY_RUN=1` prints the
`docker run` command without running it.

**If the listener runs on another machine than Home Assistant**, tell both sides where it is:

- in `secrets.yaml`: `netsec_listener: http://192.168.1.10:5515`
- on the Defender card: `live: ws://192.168.1.10:5515/live`

The live connection only works when the dashboard is opened over plain `http` on your
network. Browsers refuse an unencrypted connection from an `https` page, so away from home
the tab runs from the sensors alone: the same numbers, about a minute behind.

## 6. Send the gateway's log to the listener

[UNIFI.md, step 2](UNIFI.md#2-the-firewall-log-to-the-listener). Afterwards `/status` on the
listener shows lines arriving, and the Defender tab's status line turns from red to normal.

## 7. Create the three alarms

[UNIFI.md, step 3](UNIFI.md#3-three-alarms-that-call-home-assistant), with the three webhook
addresses the installer printed. From then on threat alerts and honeypot hits show on both
tabs, and `script.netsec_alert_response` runs for the ones that deserve attention.

## 8. Make it yours

**What happens on an alert.** Edit `packages/netsec_response.yaml`. Out of the box, a high or
urgent alert puts a notification in Home Assistant and a low or medium one writes a logbook
line. The file shows where to add a phone or lights.
[`homeassistant/examples/alert_lights.yaml`](../homeassistant/examples/alert_lights.yaml) is
a script that flashes lights in a colour that matches the severity and then puts them back.

| Tier | When |
| --- | --- |
| low | A threat with severity 4 to 6 |
| medium | Severity 7 to 8 |
| high | Severity 9, or a honeypot hit |
| urgent | Severity 10 |

Low and medium are skipped while the two-minute `timer.netsec_alert_cooldown` runs.

**The VPN tunnel.** For a qBittorrent that sends everything through its own VPN tunnel:

```sh
./install.sh /path/to/config --vpn http://192.168.1.10:8080
```

then restart Home Assistant. qBittorrent has to answer without a login from Home Assistant's
address: in qBittorrent, Web UI > "Bypass authentication for clients in whitelisted IP
subnets". [`homeassistant/optional/netsec_vpn.yaml`](../homeassistant/optional/netsec_vpn.yaml)
says what is read.

**Names and a test device.** Two optional settings near the bottom of
`packages/netsec_defender.yaml`, both marked EDIT: `known_hosts` gives a name to addresses
UniFi reports without one, and `testers` names your own test device, by address and by MAC, so
its events are drawn green and never counted. These two are replaced by an update, so note
them down.

**The Flow tab's sign-in marker.** Set `ha_device` on the Flow card to the name UniFi shows
for the machine Home Assistant runs on, and failed sign-ins are pinned to that device.

## Checking that it all works

- **Flow tab:** vessels, and a "last 24 hours" figure that moves every five minutes. If it
  says "Summary only", see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
- **Defender tab, at home over http:** the status line is not red, and meteors appear as the
  gateway blocks things (on a quiet line that can take a minute).
- **Alerts:** in Developer tools > Actions, switch to YAML mode and run the safety net as a
  test. It answers with what it would do (`alert_raised`, `kind`, `score`) and raises nothing:

  ```yaml
  action: script.netsec_threat_fallback
  data:
    test: true
    wait: 0
    entry:
      t: "2026-01-01T00:00:00+00:00"
      k: threat
      lvl: high
      sc: 7
      dev: homeserver
      lip: 192.168.1.10
      rip: 203.0.113.5
      sig: Test signature
  ```
- **The five-minute check:** `automation.network_check_the_gateway_s_log_for_missed_events`
  has a trace every five minutes, and no "Security log check is not working" notice appears.

## Updating

```sh
cd netsec-defender && git pull
./install.sh /path/to/config
```

Restart Home Assistant, then change the number after `?v=` on both dashboard resources, or
browsers keep the old card for up to a month. If you run the listener, copy the new
`listener-dist/listener.cjs` over the old one and `docker restart netsec-edge` (its record is
saved on stop and loaded again).

Your `netsec_response.yaml` is left alone. If you changed `netsec_defender.yaml`, your copy is
kept beside the new one as `netsec_defender.yaml.bak-<date>`: move your two EDIT settings
across.

## Uninstalling

```sh
./uninstall.sh /path/to/config            # the cards, scripts and packages
./uninstall.sh /path/to/config --purge    # also your response file, the recorded data and the webhook secrets
```

It lists what it will remove and asks first, then says what is left for you: the dashboard
resources and tabs, the MQTT sensors' definitions on the broker, the gateway's alarms and API
key, and the listener.

## Installing by hand

Everything `install.sh` does can be done by hand:

1. Copy `dist/` to `<config>/www/netsec-defender/`. If a `.js.gz` from an earlier version lies
   beside a `.js` file, delete it: Home Assistant would serve it in place of the new file.
2. Copy the five `homeassistant/netsec_*.py` files to `<config>/`.
3. Copy `homeassistant/packages/*.yaml` to `<config>/packages/` and make sure
   `configuration.yaml` has, under `homeassistant:`, the line
   `packages: !include_dir_named packages`.
4. Add to `secrets.yaml`: `unifi_api_key`, and three long random values as
   `netsec_webhook_threat`, `netsec_webhook_honeypot` and `netsec_webhook_log`.
5. Carry on at step 3 above.

## Home Assistant OS

Not tried. What should differ:

- Run the installer from the Terminal & SSH add-on, against `/config` (or `/homeassistant`).
  The scripts themselves run inside Home Assistant, which has the Python they need.
- Home Assistant OS cannot run the listener's container. Run it on another machine (a
  Raspberry Pi is plenty) and follow "If the listener runs on another machine" in step 5.
- The installer's test of the gateway is skipped there; watch `sensor.network_flows` after
  the restart instead.
