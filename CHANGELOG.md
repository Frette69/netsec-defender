# Changes

## First public release

Defender card 1.6.1, Flow card 1.1.3, listener 2.2.0.

**Defender tab**
- Earth inside the firewall's shield; meteors sized and coloured by severity.
- Live firewall feed from the listener, merged with the gateway's traffic flows.
- Counting that never depends on drawing, and gaps that are shown, not hidden.
- Point at a meteor to hold it, click for details and lookup links.
- The firewall portal for port forwards, and a sealed tunnel for a qBittorrent VPN with a
  leak check. Knocks on the gateway's own VPN server are kept apart from traffic let in.
- Lower quality by itself on a computer without a graphics card.

**Flow tab**
- The network as a bloodstream: follow a vessel inward to a device or outward to a site, a
  host and a single address, down to each connection.
- Views by place, country and app; search; an owner lookup that runs only on a click.
- A heartbeat and flow sound made in the browser, off until switched on.

**Home Assistant**
- One package with the sensors, helpers and automations; a second file, yours, for what the
  house does about an alert.
- Alerts that arrive without details are looked up in the gateway's own log; a five-minute
  check files events the gateway reported to nobody; a safety net raises the alert when
  UniFi's own call never came.

**Kit**
- `install.sh` and `uninstall.sh`, a start script for the listener, test pages with sample
  data.
