# How it works

## Where the data comes from

Two gateway logs describe traffic arriving from the internet. Neither is complete alone, and
they overlap only for port forwards.

| | Firewall log (syslog) | Traffic flows (the web API) |
| --- | --- | --- |
| The default "Block All Traffic" rule | yes, every packet | no |
| Region blocking | no | yes |
| Let in through a port forward | yes | yes, with country and target |
| Let in to the gateway itself (its VPN server) | no | yes |
| Delay | about a second | one to five minutes |

```
gateway ──syslog UDP 5514──▶ netsec-edge listener (a container)
                               24-hour record on disk, running totals, bursts grouped
                               ├─ ws://<listener>:5515/live ─────────▶ the Defender tab, live (home network only)
                               └─ GET /summary, /status
gateway ──traffic flows, every 5 min──▶ netsec_flows.py ─▶ sensor.network_flows
                                                          ├▶ /config/.netsec_edge.json
                                                          └▶ /config/.netsec_veins.db   (the day, for the Flow tab)

        netsec_edge.py merges both ──────────▶ sensor.network_edge           (panels, replay, sample)
        netsec_edge.py --counter ────────────▶ sensor.network_edge_blocked   (running total, every minute)
gateway ──webhook──▶ "Network: security event log" ─▶ sensor.netsec_events   (alerts, at once)
gateway ──webhook──▶ "Network: UniFi threat alert" / "... honeypot alert" ─▶ script.netsec_alert_response

gateway's own security log ──every 5 min──▶ "Network: check the gateway's log for missed events"
                       └─ an event the list lacks ─▶ "Network: security event log" (filed and counted)
"Network: security event log" ──each new threat or honeypot hit──▶ "Network: raise a missed threat alert"
                       └─ only if UniFi's own alert never came ─▶ the alert automation for that kind of event
```

## The Defender tab

**Counting never depends on drawing.** "Stopped" follows the listener's running total, so
events that arrive while the tab is hidden, in a burst too big to draw, or while the live
connection is down are still counted. Meteors only decide when the number moves. Away from
home (https, no live connection) the count comes from `sensor.network_edge_blocked` each
minute and a sample of the traffic is drawn.

**Gaps are shown, not hidden.** The listener records every stretch when nothing could be
recorded (its own restarts, or the gateway sending nothing for 90 seconds) and the tab adds
"N min not recorded" under the 24-hour figures. The gateway stops sending for up to a minute
after it finds the port closed, so each listener restart costs about that. The status line
turns red when the gateway stops sending or the listener is down. A traffic log that has gone
stale, lines the server dropped, and rows the card could not read are each named on the tab
and left out of the figures, never drawn as something else.

**Opening the tab** replays a sample of the last hour in about half a minute. Those lines are
marked REPLAY and do not count.

**Pointing and clicking.** A meteor under the pointer holds still, with a ring round it and a
tag saying what it is. It flies on one second after the pointer leaves, and counts when it
lands. Clicking it, or any address in the lists, opens its details with lookup links. Nothing
is looked up until you click a link, and a device name or a home address gets no links.

**Server replies are not "reaching out".** UniFi marks an alert outgoing by the packet that
matched, so a server at home answering a stranger with "403 Forbidden" looks outgoing. The
card shows these as the server answering a request.

### Two ways in

**The portal ("FIREWALL")** stands for the firewall's open doors: port forwards. A ship is one
connection the gateway let in through one of them, and "Let in" counts these.

**The tunnel ("VPN")**, with the optional VPN sensor, is a qBittorrent that sends everything
through its own VPN tunnel. The gateway only sees one stream of scrambled packets, so the
figures come from qBittorrent itself: `netsec_vpn.py` asks it every 30 seconds for its speeds
and the address the world sees it under.

- The light in the tube is that traffic: inward for what is coming down, outward for what is
  going up, more and faster the busier it is.
- **up:** lit, hatch open. **down** (amber, hatch shut): qBittorrent runs but has no
  connection. **no answer** (grey): it is stopped, asks for a login, or no reading has come
  for three minutes.
- **LEAK** (red): the address qBittorrent reports is one of your home's own.
  `netsec_flows.py` writes those to `/config/.netsec_wan.json` on every run, readable by its
  owner only, so the comparison is made without asking anyone. When that list is missing or
  over six hours old the tab says the check could not be made, not that all is well.

**The hatch is also the door of the gateway's own VPN server**, if it has one. The firewall
lets packets through to that port on purpose, and the VPN ignores them unless they carry a
user's key. The traffic flows count each as "let in", so `netsec_flows.py` keeps them apart: a
packet that got no answer is a knock and breaks up at the hatch; one that was answered is a
real connection and goes in as a green ship. Neither counts under "Let in". The answered case
has only been tried with made-up data.

**Stray packets from the VPN provider.** After a VPN tunnel restarts, the provider's server
can keep sending to the old tunnel's port for a while. The firewall drops those, so the
server's address shows up among the blocked. The card knows that address (qBittorrent reports
it), marks it "your VPN" and draws those packets as small green pebbles at the hatch. They
still count as blocked, because they were.

## The Flow tab

A day of traffic is easily a hundred thousand connections, far too many for a sensor. So
`netsec_flows.py` also keeps them in a small database, `/config/.netsec_veins.db` (SQLite,
tens of megabytes). Each five-minute run writes only what is new and deletes what is older
than a day.

The card asks one question at a time through the Home Assistant action
`shell_command.netsec_veins`, which runs
`netsec_veins.py v1 <span> <inside> <outside> [options]` and returns its JSON. The first lines
of that script explain each part. Nothing is stored in Home Assistant's state or database for
this, and nothing runs while nobody has the tab open.

- The script opens the database read-only, checks every argument against a fixed pattern,
  and only ever passes it to the database as a bound value. Home Assistant hands the
  arguments over without a shell.
- The card sends back only ids that have the shape the script itself gave out, and checks
  every field of an answer before use.
- A connection that comes in through a port forward is counted on the device behind the door,
  not on the gateway.

**Without the database** (before Home Assistant has loaded the shell command, or when it
fails) the card draws from `sensor.network_flows` alone and says "Summary only" and why.

**Who owns an address.** Nothing is looked up until you click "Who owns this address?". Then
`netsec_veins.py` asks your DNS for the address's own name and the public address registry
(rdap.org, which passes the question on to ARIN, RIPE and the others) for the owner of its
block. Only that one address is sent, only for public addresses, and only an organisation's
name is taken, never a person's. The answer is kept for 30 days in `/config/.netsec_who.json`.

**Apps.** The gateway recognises the application behind most connections. The script keeps
that with each flow and the gateway's list of names in `/config/.netsec_dpi_apps.json`
(fetched once a week).

**Sound** is made in the browser, with no audio files: a heartbeat in time with the pulsing
gateway, the rush of the flow under it, a whoosh when you follow a vessel, and two bell notes
for a new alert. It is off until its button is clicked and stops while the tab is out of
sight.

**Not in it:** traffic between two devices at home, more than a day of history, and speeds
fresher than the five-minute reading.

## Alerts

### An alert that arrives without details

UniFi's webhook sometimes carries only the text that its alarm was triggered, with no event
attached. "Network: security event log" then refreshes `sensor.network_security_lookup`, which
runs `netsec_lookup.py`: it reads the gateway's own security log and the traffic-flow entry
holding the intrusion-detection match. If the event is already listed the trigger is ignored.
If the gateway has nothing either, the entry is filed with the level `unknown` ("details
missing"), never as low.

### Events UniFi reports to nobody: the five-minute check

A webhook can also not arrive at all. "Network: check the gateway's log for missed events"
runs every five minutes:

1. It refreshes `sensor.network_security_lookup`: the gateway's security log for the last six
   hours, newest 60 events. Each event's details are looked up once and cached, so a run with
   nothing new is one small request.
2. It pairs the gateway's events with the list on `sensor.netsec_events` in three passes,
   nearest in time first: same address in the same second; no address known, same second; same
   address within three minutes. One entry covers one event. Honeypot hits pair by MAC; sign-ins
   are left out. UniFi's webhook and its log share no event id, so time and address are all
   there is.
3. What stays unpaired is sent to "Network: security event log", oldest first, at most ten per
   run, once it is two minutes old with its details or six minutes old without.

A missed event therefore appears a few minutes late, and events of the last six hours are
recovered after Home Assistant has been down.

When the check itself fails, the sensor reads `unknown` and nothing is filed. After about 15
minutes the notice "Security log check is not working" appears, and it goes away by itself
when a check succeeds. When there is more than the check can compare, the notice "Security
log check cannot see every event" says so.

Known limits: only the newest 60 events of six hours are compared; an entry filed as "details
missing" is not replaced when the real event is found later, so both stay and the total is
one too high.

### The safety net

UniFi reports every event twice: to its alert automation and to the event log. When the log
gets a report and the alert gets none, nothing would be raised. So the log makes sure the
alert happens.

- `input_text.netsec_alerts_handled` holds the five newest events the alert automations dealt
  with, each as `time|key|u` (UniFi's own webhook) or `f` (raised by the safety net). The key
  of a threat is its two addresses in alphabetical order; of a honeypot hit, `hp~` and the
  device's MAC.
- The script "Network: raise a missed threat alert" is started for every new entry. It ignores
  sign-ins and "details missing" entries, and does nothing while the alert automation for that
  kind of event is switched off. It waits 15 seconds, stops if the record has the same key
  within two minutes of the event, and otherwise fires `netsec_threat_alert` or
  `netsec_honeypot_alert`.
- Each alert automation has a second trigger on its event and applies its usual rules to it,
  so the severity rules and cooldowns live in one place.
- A honeypot alert's ten-minute pause is per device: a second hit from the same MAC within ten
  minutes is ignored, and a hit from another device alerts at once.
- An event more than ten minutes old carries its clock time in the message.

The record holds five events. If more than five other alerts are handled between an alert and
the moment its event is filed late, that alert can repeat.

To switch it off: disable "Network: check the gateway's log for missed events" to stop the
five-minute check, or the step "Start the safety net for the alert" in "Network: security
event log" to stop the safety net. Nothing else depends on either.

## What it costs

Rough figures for a busy home network, around 100,000 connections a day:

- **On the Home Assistant machine, always:** about 1.5% of one processor thread. Nearly all of
  that is the five-minute traffic run: about 4 processor-seconds, with a peak of about 600 MB
  of memory for a few seconds. The listener uses about 50 MB.
- **Loading a tab:** the Defender card is about 800 KB, sent compressed as about 210 KB. The
  Flow card is about 100 KB.
- **Drawing** is done by the browser that shows the tab. With a graphics card that is
  nothing to speak of. Without one, every frame of the 3D scene is worked out on the
  processor; the card recognises a software renderer and starts at 12 frames a second, no
  glow and three quarters of the resolution. `max_fps` and `lite` on the card override that.
  The Flow tab is flat on purpose and costs a few milliseconds a frame anywhere.
- Nothing is drawn, and the Flow tab asks nothing, while no one has the tab open.

## Limits and hardening

**The listener.** Nothing it receives can stop it or fill its memory, and whatever it has to
leave out is counted and shown.

- A log line must come from the gateway's address, be at most 2,048 bytes and name a real IP
  address. Ports, protocols and rule names that are not what they should be are blanked. What
  is refused is counted by reason.
- It remembers at most 20,000 addresses an hour and 120,000 in the 24-hour record. Beyond
  that, connections are still counted in the totals, without their address.
- At most 4,000 events of one second are kept one by one; the rest of that second is counted
  in one lump.
- At most 24 tabs at once, only from pages served from a home-network address, and a tab that
  sends anything is disconnected. Web requests: `GET` and `HEAD` only.
- It runs as an unprivileged user on a read-only file system with only its `data/` folder
  writable, so it cannot change its own program.
- It still believes any device on your network that sends from the gateway's address: syslog
  over UDP cannot prove its sender. A forged feed can add false meteors and counts to the
  Defender tab. It cannot stop the listener, reach the alert automations (those come from
  webhooks), or put anything on the page but text.

**The gateway's certificate** is remembered on first contact, and the API key is sent only to
a gateway that shows the same one.

**The cards** check every row from the sensors and the live feed before use. A row that is
not what it should be is left out and counted. The live connection is reopened when nothing
has arrived for 75 seconds, and the scene is rebuilt when the browser takes the graphics away
and gives them back.

**The automations** queue up to 100 reports and write a warning in Home Assistant's log when
even that overflows. A test device is recognised by its address and MAC only, never by a name
it gives itself.

**Yours to look after:**

- `secrets.yaml` holds the API key and the three webhook values. Anyone who can read that
  file can read your gateway and inject events.
- The data files in `/config` (`.netsec_*`) hold a day of your network's traffic. Keep the
  configuration folder off any open file share.
- `/config/www` is served without a login. Never put data there.

## Files

| In the repository | What it is |
| --- | --- |
| `src/` | The Defender card (three.js): `card.js` the element and panels, `scene.js` the 3D scene, `meteors.js`, `actors.js`, `vpn.js`, `severity.js`, `util.js` |
| `src/flow/` | The Flow card (plain canvas): `card.js`, `layout.js`, `vessels.js`, `data.js`, `sound.js` |
| `listener/` | The syslog listener and its tests |
| `homeassistant/` | The five scripts, the packages, the dashboard tabs, an example |
| `harness/` | Test pages, and `make-sample.mjs`, which writes their invented sample data |
| `dist/`, `listener-dist/` | The built files that `install.sh` copies |

| In Home Assistant's configuration folder | Written by |
| --- | --- |
| `.netsec_flows_cache.json.gz`, `.netsec_veins.db`, `.netsec_edge.json`, `.netsec_wan.json`, `.netsec_dpi_apps.json`, `.netsec_fingerprints.json`, `.netsec_gateway_pin.json` | `netsec_flows.py` |
| `.netsec_edge_merged.json`, `.netsec_edge_counter.json` | `netsec_edge.py` |
| `.netsec_lookup_cache.json` | `netsec_lookup.py` |
| `.netsec_who.json` | `netsec_veins.py`, only after you click "Who owns this address?" |
