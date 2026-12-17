# Troubleshooting

Most problems show themselves on the tabs: the status line of the Defender tab and the note
under the Flow tab's totals say what is missing. This page goes from what you see to the
cause.

Several fixes run a script by hand "where Home Assistant runs". That means:

| Installation | Command |
| --- | --- |
| Home Assistant Container | `docker exec homeassistant python3 /config/<script>` (your container's name may differ) |
| Home Assistant OS | The same command, from the Advanced SSH & Web Terminal add-on with its protection mode switched off. Without that, Home Assistant's log only says that the command failed, not why |

Each script prints one JSON object on success and a short reason on failure.

## `sensor.network_flows` stays `unknown`

Run `netsec_flows.py` by hand and read what it says.

| It says | Cause |
| --- | --- |
| `no API key` | `unifi_api_key` is missing from `secrets.yaml` |
| A 401 or 403 from the gateway | The key is wrong, was deleted, or belongs to an account that may not see the Network application |
| A time-out, or "connection refused" | The gateway is not at `192.168.1.1`: add `unifi_host: <address>` to `secrets.yaml` |
| The certificate changed | See the next section |

The first run asks for a whole day and can take a minute. If Home Assistant's log says the
command timed out on the first try, wait for the next five-minute run: later runs only fetch
what is new.

## The gateway's certificate changed

The scripts remember the gateway's certificate and refuse to send the key to anything that
shows another one. After a gateway reset or replacement, or a renewed certificate, every run
fails, the Flow tab stops updating, and after about 15 minutes Home Assistant shows the
notice "Security log check is not working".

Check that the change is yours. Then accept the new certificate, where Home Assistant runs:

```sh
python3 /config/netsec_flows.py --trust-gateway
```

It prints the old and the new fingerprint. Everything resumes on the next run.

## The Flow tab says "Summary only"

The tab draws from the sensor alone because the one-day database did not answer.

- **Right after installing:** the shell command is loaded at start. Restart Home Assistant.
- **`shell_command.netsec_veins` is missing** in Developer tools > Actions: the package is not
  loaded. Check that `configuration.yaml` has `packages: !include_dir_named packages` under
  `homeassistant:` and that the two files are in that folder.
- **The database is not there yet:** `netsec_flows.py` writes `/config/.netsec_veins.db` on
  its first successful run.

## The Defender tab

| The tab says | It means |
| --- | --- |
| The status line is red and says the listener is down | The listener is stopped, or Home Assistant cannot reach it. Try `curl http://<listener>:5515/status`. When it runs on another machine than Home Assistant, set `netsec_listener` in `secrets.yaml` |
| The status line is red and says the gateway has stopped sending | The listener runs but gets no log lines. Check UNIFI.md step 2, and that `GATEWAY` in the listener's start command is the address the lines really come from (`diag.skipped` in `/status` counts the lines it refused, by reason) |
| `no traffic log` | `/config/.netsec_edge.json` is missing: `netsec_flows.py` has not run successfully yet |
| `traffic log 2.1 h old` | `netsec_flows.py` has not written a new file for 15 minutes or more. Region blocks and let-in traffic are left out of the last-hour figures until it does |
| `traffic log incomplete` | The gateway had more flows than one run fetches |
| `N min not recorded` | The listener was restarting, or the gateway sent nothing for over 90 seconds. Shown so a hole does not look like a quiet spell |
| `N log lines lost by the server` | The machine dropped lines before the listener could read them |
| A `+` after the number of attacker addresses | A flood passed the listener's address limit. Every blocked connection is still counted |
| Nothing moves, but the numbers are right | Away from home, or over `https`, there is no live connection: the tab counts from the sensors, about a minute behind, and draws a sample |

**No live connection at home.** The card connects to `ws://<the address in the browser's
bar>:5515/live`. If the listener is elsewhere, set `live:` on the card. Over `https` browsers
forbid it; that is not a fault.

**Slow or hot device.** The scene needs a graphics card to be cheap. The card notices a
software renderer and lowers its quality by itself; `lite: true` and `max_fps: 12` on the
card force it.

## The event list and totals are missing

`sensor.netsec_events` and the three `sensor.netsec_*_total` sensors are MQTT sensors. The
automation "Network: security event log" publishes their definitions each time Home Assistant
starts.

- The MQTT integration must be set up and connected.
- MQTT discovery must be on, with the default prefix `homeassistant` (it is unless you
  changed it).
- Then restart Home Assistant once more, or run that automation's start branch by restarting.

## Alerts do not arrive

1. **Is the event in the list?** If the Defender tab shows it but nothing was raised, look at
   the trace of "Network: UniFi threat alert". A severity of 0 to 3 raises nothing by design,
   and 4 to 8 are skipped while the cooldown timer runs.
2. **Not in the list either:** UniFi's call did not reach Home Assistant. Check the alarm's
   address (plain `http`, Home Assistant's address on your network, the right one of the
   three), and that the gateway can reach Home Assistant. The webhooks answer local addresses
   only.
3. **It shows up some minutes late:** UniFi never called. The five-minute
   check found the event in the gateway's own log and filed it. That is the safety net doing
   its job; if it happens every time, the alarm in UniFi is not set up right.

To see what UniFi would have to send, this is the shape the automations read. Posting it to
the "every event" address from a machine on your network files a test event:

```sh
curl -X POST -H 'Content-Type: application/json' http://<home-assistant>:8123/api/webhook/<id> -d '{
  "name": "Threat Detected", "severity": 0, "message": "Test event",
  "parameters": { "src": "203.0.113.5", "dst": "192.168.1.10", "spt": "40000", "dpt": "443",
    "proto": "TCP", "act": "alert", "UNIFIdirection": "incoming", "UNIFIrisk": "low",
    "UNIFIipsSignature": "Test signature", "UNIFIdstClientHostname": "homeserver" } }'
```

It is counted like a real one, so expect the threat total to go up by one.

## The notices in Home Assistant

| Notice | Cause |
| --- | --- |
| Security log check is not working | The gateway's security log could not be read for about 15 minutes: gateway unreachable, key changed, or certificate changed. It goes away by itself when a check succeeds |
| Security log check cannot see every event | More than 60 security events in six hours, or one that could not be read. Until it clears, the gateway's own log is the complete record |

## After an update the old card still shows

Change the number after `?v=` on the dashboard resource and reload the page. If you copied
files by hand, make sure no old `netsec-defender.js.gz` lies beside the new
`netsec-defender.js`: Home Assistant serves the `.gz` in place of the file.

## Checking the listener

```sh
curl http://<listener>:5515/status
```

shows the lines received, the events made of them, what was skipped and why (`diag`), the
running totals, how long nothing could be recorded (`blind24`), how many addresses it
remembers, and whether its record is being saved (`saved`, `save_errors`).

`docker logs netsec-edge` shows its own log. Its record is in the `data/` folder beside
`listener.cjs`, and that folder must be writable by the user the container runs as.
