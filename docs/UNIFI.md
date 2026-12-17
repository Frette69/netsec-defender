# The gateway's side

Three things are set up in the UniFi Network application. The first is needed for anything to
work; the other two can follow later.

| Step | Gives you |
| --- | --- |
| 1. An API key | The Flow tab, and the region-block and let-in half of the Defender tab |
| 2. The firewall log to the listener | The live half of the Defender tab: every blocked connection as it happens |
| 3. Three alarms that call Home Assistant | Threat alerts and honeypot hits on both tabs, and your alert response |

The menu names below are those of the Network application in late 2026. Ubiquiti moves them
between versions; what matters is given in each step so you can find it under another name.

Nothing here changes how the gateway treats traffic. It only makes it report.

## 1. An API key

In the Network application: **Settings > Control Plane > Integrations**, create an API key
and copy it. It is shown once.

Give it to the installer when it asks, or put it in Home Assistant's `secrets.yaml`:

```yaml
unifi_api_key: <the key>
unifi_host: 192.168.1.1     # only when the gateway is at another address
```

What to know about it:

- The scripts only read: traffic flows, the list of devices, networks, port forwards, WAN
  health and the security log. A key made by a view-only administrator should be enough, but
  that has not been tried. Prefer the view-only one and fall back to a full one if a sensor
  stays empty.
- The scripts read the key on every run, so a new key needs no restart.
- The gateway signs its own certificate, so it cannot be checked the usual way. Instead the
  scripts remember its fingerprint on first contact (`/config/.netsec_gateway_pin.json`) and
  send the key only to a gateway that shows the same certificate. After a gateway reset or
  replacement, or when its certificate is renewed, they stop and send nothing until you accept
  the new one: see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-gateways-certificate-changed).
- The traffic flows come from the Network application's own web API. It is not documented and
  can change with an update.

## 2. The firewall log to the listener

Start the listener first ([INSTALL.md, step 5](INSTALL.md#5-start-the-listener)).

**Send the log.** Under **CyberSecure > Traffic Logging**:

- Activity Logging (Syslog): **SIEM Server**
- Contents: **Gateway** only
- Server address: the machine the listener runs on
- Port: **5514**

Leave "Firewall Default Policy" and "Debug Logs" off. The first can reach millions of lines a
day.

**Choose what is logged.** Under **Policy Engine > Policy Table**, open the two built-in
"Block All Traffic" policies, the one from External to Gateway and the one from External to
Internal, and tick **Syslog Logging** on each.

That is the whole feed: every packet the default rule drops at your front door, plus each
connection let in through a port forward. Check it at `http://<listener>:5515/status`: the
count of lines received goes up.

What this log does not hold, and where it comes from instead:

| | Firewall log (this step) | Traffic flows (step 1) |
| --- | --- | --- |
| The default "Block All Traffic" rule | yes, every packet | no |
| Region blocking | no | yes |
| Let in through a port forward | yes | yes, with country and target |
| Let in to the gateway itself (its VPN server) | no | yes |
| Delay | about a second | one to five minutes |

The Defender tab merges the two.

## 3. Three alarms that call Home Assistant

UniFi's **Alarm Manager** can call a web address when something happens. Home Assistant has
three such addresses waiting; `install.sh` printed them, and prints them again whenever it is
run. Each looks like

```
http://<Home Assistant's address>:8123/api/webhook/<48 letters and digits>
```

Use Home Assistant's address on your own network, with `http`. The webhooks refuse calls from
outside the local network.

Create three alarms. For each: the trigger below, the action **Webhook**, method **POST**,
and UniFi's own content left as it is.

| Alarm | Trigger | Address |
| --- | --- | --- |
| Threat alert to Home Assistant | Threat Detected | the "threats" address |
| Honeypot alert to Home Assistant | Honeypot Triggered | the "honeypot hits" address |
| Security events to Home Assistant log | Threat Detected **and** Honeypot Triggered | the "every event" address |

The third one feeds the list both tabs draw from. The first two start your alert response.
They are separate on purpose, so that a quiet period on one kind of alert can never swallow
the other.

What the automations expect from UniFi is its standard message: a `name`, a `severity` from
0 to 10, a `message`, and `parameters` holding the addresses, ports and the fields whose
names start with `UNIFI`.

UniFi's webhooks are not fully reliable: one can arrive with no details, or not at all. Two
things cover that, and both need only step 1:

- an alert with no details is looked up in the gateway's own security log;
- every five minutes the gateway's log is compared with the list, and anything missing is
  filed, counted and alerted late. [HOW-IT-WORKS.md](HOW-IT-WORKS.md#alerts) has the details.

## Optional settings worth knowing

- **Honeypot** (in the security settings): a decoy address on your network. Anything that
  touches it is scanning from the inside. Without it the honeypot alarm never fires.
- **Intrusion prevention, detect or block.** In detect-only mode an alerted connection still
  reached its target, and the Defender tab draws it hitting Earth. That is the gateway's
  setting, not this dashboard's.
- **Region blocking.** Blocked regions show on the Defender tab through the traffic flows,
  a few minutes behind.
- **Port forwards.** Each one is a door in the portal on the Defender tab; the details panel
  lists them when you click the portal.
