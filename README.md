# netsec-defender

Two full-screen Home Assistant tabs that show, as it happens, what a UniFi gateway's firewall
is doing and where the network's traffic goes.

**Defender** puts Earth inside the firewall's shield. Every meteor is a real event: a blocked
connection, a threat alert, a honeypot hit, a failed sign-in.

![The Defender tab: Earth inside a shield, with a portal for port forwards and a tunnel for the VPN](docs/img/defender.jpg)

**Flow** draws the network as a bloodstream. The gateway is the heart, vessels branch out to
the places your devices talk to and in to your networks and devices, and you can follow any
vessel down to a single connection.

![The Flow tab: the gateway in the middle, vessels to sites on the left and device groups on the right](docs/img/flow.jpg)

Both screenshots show made-up sample data.

## What you see

### Defender

| You see | It is |
| --- | --- |
| Small orange meteor breaking on the shield | An incoming connection the gateway blocked |
| Bigger amber meteor | The same address came in eight or more times today |
| Orange boulder labelled ×102 | A burst: one address sent that many packets inside one second |
| Yellow, orange, red or crimson meteor hitting Earth | A threat alert: low, medium, high or very high. With intrusion prevention set to detect only, alerted traffic reached its target |
| Pale grey meteor hitting Earth | An alert whose details could not be found anywhere |
| Purple meteor appearing inside the shield | A honeypot hit: something already on your network is scanning it |
| Yellow meteor at the portal | A failed Home Assistant sign-in |
| Green meteor | Your own test device, if you name one. Never counted |
| Thick coloured streak leaving Earth | One of your devices reached out to something flagged |
| The portal, tagged FIREWALL, and teal ships through it | Your port forwards, and each connection let in through one |
| The tunnel, tagged VPN | Optional: a qBittorrent VPN tunnel, lit by its real traffic. It turns red if the tunnel leaks |
| Pale meteor breaking at the tunnel's hatch | A knock on the gateway's own VPN server that got no answer |
| Blue wisps leaving Earth | Uploads, at the real rate, toward your real top destinations |
| Satellites | Your busiest devices |

Point at a meteor, a ship, the portal or the tunnel and it holds still and says what it is.
Click it for details and lookup links. Nothing is looked up until you click a link.

The count never depends on the drawing. Events that arrive while the tab is hidden, or in a
burst too big to draw, are still counted. Anything the tab could not record is shown as a gap
("12 min not recorded"), not hidden.

### Flow

| You see | It is |
| --- | --- |
| The pulsing orb in the middle | The gateway. It beats faster the more is going through it right now |
| Vessels on the left | The places your devices talk to, by site, country or app |
| Vessels on the right | Your networks, then the groups of devices on each |
| Width of a vessel | Traffic in the chosen time span, 1 hour or 24 hours |
| Teal dots, amber dots | Coming in, going out |
| A chip on a vessel, a ring round its end | Something happened there: an alert, a failed sign-in, addresses turned away, an open port forward |

Click any vessel and the view walks on in that direction: a network, a group, a device; or a
site, its hosts, the addresses behind a host. The end of a vessel is one address, with every
single connection to it listed. A search box finds a place by part of its name. Sound (a
heartbeat in time with the traffic) is off until you switch it on.

## What you need

- **Home Assistant.** Built and tested on 2026.12. The package uses syntax that arrived by
  2025.10, so older versions will not load it. It runs on Home Assistant Container; Home
  Assistant OS should work but has not been tried. Everything expects the configuration at
  `/config`.
- **The MQTT integration**, with a broker. The event list and three totals are MQTT sensors.
- **A UniFi gateway** on UniFi OS (a Dream Machine or a Cloud Gateway) with the
  Network application's traffic flows and, for the alert parts, intrusion prevention and the
  Alarm Manager. It reads the gateway with an API key and changes nothing on it.
- **Somewhere to run one small Docker container**, for the live firewall feed. Optional:
  without it the Defender tab shows region blocks and let-in traffic only, and says so.
- **Optional:** qBittorrent behind its own VPN tunnel, for the tunnel on the Defender tab.

## Install

On the machine that holds Home Assistant's configuration folder:

```sh
git clone <this repository's address> netsec-defender
cd netsec-defender
./install.sh /path/to/homeassistant/config
```

The installer copies the cards, five scripts and two packages into that folder, makes three
random webhook addresses, asks for the gateway's API key, and prints what is left to do by
hand: restart, add two dashboard resources, paste two tabs, and three steps on the gateway.
It keeps a dated copy of anything of yours it replaces and can be run again after an update.

The full walk-through is in [docs/INSTALL.md](docs/INSTALL.md), the gateway's side in
[docs/UNIFI.md](docs/UNIFI.md).

## How it fits together

```
gateway ──syslog, UDP 5514──▶ listener (Docker) ──▶ the Defender tab, live (home network only)
                                   └──────────────▶ sensor.network_edge, sensor.network_edge_blocked
gateway ◀──API key, every 5 min── netsec_flows.py ─▶ sensor.network_flows, and a one-day database
                                                     that the Flow tab asks through a shell command
gateway ──webhooks──▶ three automations ──▶ sensor.netsec_events, and your alert response
gateway ◀──every 5 min── a check of its own security log, for events it reported to nobody
```

[docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) explains each part, what is counted, the limits,
and what was done to harden it.

## Privacy and safety

- **Nothing leaves your network by itself.** The one exception runs only on your click: "Who
  owns this address?" on the Flow tab asks your DNS and the public address registry
  (rdap.org) about that one address.
- **It only reads the gateway.** The API key is sent only to a gateway that shows the
  certificate remembered on first contact.
- **The cards' folder holds code only.** Home Assistant serves `/local/` without a login, so
  no network data is ever written there.
- **Keep the dashboard for administrators.** It shows what every device on your network does.
- **The webhooks only answer on your local network**, and their addresses are random. Treat
  them like passwords.
- **The listener has no login.** It serves addresses and ports of internet traffic hitting
  your gateway, to pages opened from a home-network address. Syslog over UDP cannot prove its
  sender, so a device on your network could feed it false lines. Its limits are in
  [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#limits-and-hardening).

## Status

This was built for one house and is published as it stands. It has been installed and
checked on the system it was built on; treat it as a starting point for yours.

- It reads the gateway through the Network application's own web API, which UniFi does not
  document and may change in an update.
- Home Assistant OS has not been tried. The notes for it in the install guide follow from how
  it is laid out.
- It is not in HACS. The two cards depend on scripts, sensors and automations that HACS does
  not install.
- A week of history, traffic between two devices at home, and the dashboard's other tabs are
  not part of this.

## Build from source

`dist/` and `listener-dist/` hold the built files, so installing needs no build. To change
the cards or the listener:

```sh
npm install
node build.mjs                    # dist/: both cards, models, fonts, audio, licences
npm run build:listener            # listener-dist/listener.cjs
node listener/test.mjs listener-dist/listener.cjs
node serve.mjs                    # test pages at http://localhost:8765/harness/ and /harness/flow.html
```

The test pages run both cards on sample data, with buttons that fire each kind of event.
The sample data is invented: `node harness/make-sample.mjs` writes it (a made-up house,
documentation addresses, `.example` names), and nothing in it comes from a real network.

## Credits and licence

MIT, see [LICENSE](LICENSE).

The Defender scene is based on [Edge-Defender](https://github.com/cchamp-msft/Edge-Defender)
by Charles Champion (MIT): its scene code, syslog parsing, the gate and courier models and
the ambient track. It also bundles [three.js](https://threejs.org/) (MIT), the
[ws](https://github.com/websockets/ws) library (MIT) and the Orbitron and Rajdhani fonts (SIL
Open Font License). Their notices are in [LICENSES.txt](LICENSES.txt).

This project is not affiliated with Ubiquiti or Home Assistant.
