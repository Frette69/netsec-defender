#!/usr/bin/env python3
"""Network flows for the Flow tab ("the house's own pipes").

Asks the UniFi gateway for the traffic flows of the last hour plus the list of
devices online, the networks, the port forwards and the WAN health, boils them
down to what the dashboard draws, and prints one JSON object.
Home Assistant runs it as a command_line sensor (see packages/netsec_defender.yaml).

The API key is read from /config/secrets.yaml, line:  unifi_api_key: <key>
(or from the UNIFI_API_KEY environment variable). The gateway is looked for at 192.168.1.1
unless secrets.yaml also has a line  unifi_host: <address>  (or UNIFI_HOST is set).

The gateway signs its own certificate, so it cannot be checked the usual way. Instead its
fingerprint is remembered on first contact (/config/.netsec_gateway_pin.json) and compared on
every connection, before the key is sent. A device on the network that poses as the gateway
shows a different certificate and gets nothing. If the gateway's certificate really changes
(a reset, sometimes an update), every run fails until the new one is accepted:

    python3 /config/netsec_flows.py --trust-gateway

Offline test:  python3 netsec_flows.py --from-dir fixtures
(sample.json = flows, sta.json = clients, networks.json, portforward.json, health.json, facts.json)
"""
import gzip, hashlib, http.client, ipaddress, json, os, re, ssl, sys, time, zlib
from collections import defaultdict

PRIVATE = re.compile(r"^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|::1$)", re.I)
SECRETS = os.environ.get("NETSEC_SECRETS", "/config/secrets.yaml")
KEY_NAME = "unifi_api_key"


def secret(name):
    """One plain value from secrets.yaml (name: value), or "" when it is not there."""
    try:
        with open(SECRETS, encoding="utf-8") as f:
            for line in f:
                m = re.match(r"^\s*" + re.escape(name) + r"\s*:\s*[\"']?([^\"'#\s]+)", line)
                if m:
                    return m.group(1)
    except OSError:
        pass
    return ""


# The gateway: its address without https:// in front, and the site (almost always "default").
HOST = re.sub(r"^https?://|/.*$", "", os.environ.get("UNIFI_HOST") or secret("unifi_host") or "192.168.1.1")
SITE = os.environ.get("UNIFI_SITE") or secret("unifi_site") or "default"
HOURS = 24           # window shown on the Flow tab
CAP = 6000           # most flows fetched per run
PAGE = 500
FP_CACHE = os.environ.get("NETSEC_FP_CACHE", "/config/.netsec_fingerprints.json")
PIN = os.environ.get("NETSEC_GATEWAY_PIN", "/config/.netsec_gateway_pin.json")      # fingerprint of the gateway's certificate
CACHE = os.environ.get("NETSEC_FLOW_CACHE", "/config/.netsec_flows_cache.json.gz")   # rolling day of flows
EDGE = os.environ.get("NETSEC_EDGE_FILE", "/config/.netsec_edge.json")   # incoming feed for the Defender tab (sensor.network_edge)
VEINS = os.environ.get("NETSEC_VEINS_DB", "/config/.netsec_veins.db")    # the day's flows as a database, for the Flow tab's drill-down
VEINS_SCHEMA = 3
APP_NAMES = os.environ.get("NETSEC_APP_NAMES", "/config/.netsec_dpi_apps.json")   # the gateway's list of application names, kept a week
WAN = os.environ.get("NETSEC_WAN_FILE", "/config/.netsec_wan.json")   # the house's own public addresses, for netsec_vpn.py's leak check
EDGE_MINUTES, EDGE_CAP, EDGE_TOP = 60, 80, 8
OVERLAP = 15 * 60    # seconds re-fetched each run, so a record the gateway updated replaces the old copy
TOP_DEVICES, TOP_DEST, RECENT, TOP_IN, TOP_CC, GROUP_DEVS = 8, 8, 12, 6, 8, 5
GENERIC = re.compile(r"^(wlan\d*|eth\d*|android(-[0-9a-f]+)?|localhost|unknown|espressif|esp[-_]?[0-9a-f]*|\*)$", re.I)

# device buckets: (bucket name, pattern on the fingerprint category / device name)
BUCKETS = [
    ("Cameras & doorbell", r"cam|doorbell|ring\b|wyze|reolink|arlo|protect|nvr"),
    ("Servers & NAS", r"\bnas\b|server|unraid|synology|qnap|truenas|proxmox|docker|raspberry|\bpi\b|hypervisor|workstation"),
    ("TVs, speakers & consoles", r"\btv\b|television|roku|chromecast|sonos|speaker|nest hub|nest audio|nest mini|google home|echo|homepod|shield|fire ?tv|apple ?tv|media player|streaming|console|playstation|xbox|nintendo|switch\b|game"),
    ("Appliances & alarms", r"smoke|alarm|dryer|washer|laundry|roomba|vacuum|thermostat|water heater|fridge|oven|dishwasher|printer|\bhp[a-z]?\d|garage|sprinkler|rachio|plug|outlet|appliance|lamp|bulb|light"),
    ("Hubs & bridges", r"\bhub\b|bridge|zigbee|coordinator|z-wave|zwave|\bkvm\b|shelly|tasmota|sonoff|wled|smartthings|lutron|caseta|bond\b|gateway|controller|hue\b|philips"),
    ("Phones & PCs", r"phone|iphone|ipad|tablet|pixel|galaxy|android|laptop|desktop|\bpc\b|macbook|imac|surface|windows|linux|computer"),
]


# devices with no name at all: sort them by maker
MAKERS = [
    ("TVs, speakers & consoles", r"google|nintendo|sony|roku|amazon|sonos|samsung|vizio|tcl|hisense|apple"),
    ("Cameras & doorbell", r"nest labs|ring|wyze|arlo|reolink|eufy|blink|hikvision|dahua|ubiquiti"),
    ("Appliances & alarms", r"tuya|espressif|irobot|lg electronics|whirlpool|shelly|sonoff|ecobee|honeywell|ge appliances"),
]


def maker_bucket(oui):
    for b, pat in MAKERS:
        if re.search(pat, oui or "", re.I):
            return b
    return ""


def api_key():
    return os.environ.get("UNIFI_API_KEY") or secret(KEY_NAME)


def warn(msg):
    sys.stderr.write("netsec_flows: %s\n" % msg)


class CertificateChanged(Exception):
    """The gateway showed a certificate other than the one remembered."""


def read_pin():
    try:
        with open(PIN, encoding="utf-8") as f:
            j = json.load(f)
        fp = str(j.get("sha256") or "").lower() if isinstance(j, dict) else ""
        return fp if re.fullmatch(r"[0-9a-f]{64}", fp) else ""
    except (OSError, ValueError):
        return ""


def write_pin(fp, why):
    tmp = "%s.%d.tmp" % (PIN, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"sha256": fp, "host": HOST, "pinned": int(time.time()), "why": why}, f)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, PIN)


class PinnedConnection(http.client.HTTPSConnection):
    """An HTTPS connection that goes no further than the handshake unless the certificate is the remembered one.

    http.client reopens a connection by itself when the other end closed it, so the check
    lives in connect(): every way a connection can come to exist passes through it, and
    nothing (the API key least of all) is sent before it has returned.
    """

    def connect(self):
        super().connect()
        seen = hashlib.sha256(self.sock.getpeercert(binary_form=True) or b"").hexdigest()
        pin = read_pin()
        if not pin:
            write_pin(seen, "first contact")
            warn("the gateway's certificate is now remembered (%s)" % seen)
        elif seen != pin:
            self.close()
            raise CertificateChanged("the gateway showed another certificate than the one remembered (%s...), so nothing was sent. "
                                     "If the gateway was reset or updated, accept it with: python3 /config/netsec_flows.py --trust-gateway" % seen[:16])


def tls_context():
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE        # self-signed: PinnedConnection checks the fingerprint instead
    return ctx


class Gateway:
    """The gateway's API over one connection, kept open for all the requests of a run."""

    def __init__(self, key):
        self.key = key
        self.conn = None

    def close(self):
        if self.conn is not None:
            try:
                self.conn.close()
            except Exception:
                pass
            self.conn = None

    def call(self, path, body=None, timeout=20):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"X-API-KEY": self.key, "Content-Type": "application/json", "Accept": "application/json"}
        for attempt in (1, 2):
            reused = self.conn is not None and self.conn.sock is not None
            if self.conn is None:
                self.conn = PinnedConnection(HOST, timeout=timeout, context=tls_context())
            try:
                if self.conn.sock is None:
                    self.conn.connect()
                self.conn.sock.settimeout(timeout)
                self.conn.request("POST" if data is not None else "GET", path, body=data, headers=headers)
                r = self.conn.getresponse()
                raw = r.read()
            except CertificateChanged:
                self.close()
                raise
            except (http.client.HTTPException, OSError) as e:
                self.close()
                # A connection kept open from an earlier request may have been closed by the gateway
                # meanwhile: that is worth one more try on a new one. Anything else is a real failure.
                if reused and attempt == 1 and not isinstance(e, TimeoutError):
                    continue
                raise
            if r.status < 200 or r.status > 299:      # a redirect is never followed: the key would go with it
                raise RuntimeError("the gateway answered %d for %s" % (r.status, path.split("?")[0]))
            return json.loads(raw.decode("utf-8"))

    def data(self, path):
        """Classic API: {"data": [...]} -> list; anything else -> []"""
        try:
            j = self.call(path)
        except Exception as e:
            warn("%s: %s" % (path, e)); return []
        if isinstance(j, dict):
            j = j.get("data", [])
        return [x for x in j if isinstance(x, dict)] if isinstance(j, list) else []

    def flows(self, since_ms, until_ms):
        base = {"pageSize": PAGE, "timestampFrom": since_ms, "timestampTo": until_ms}
        path = "/proxy/network/v2/api/site/%s/traffic-flows" % SITE
        out = []
        for page in range(CAP // PAGE + 1):
            j = self.call(path, dict(base, pageNumber=page))
            items = j if isinstance(j, list) else ((j or {}).get("data") or [])
            items = [x for x in items if isinstance(x, dict)]
            out.extend(items)
            if len(items) < PAGE or len(out) >= CAP:
                break
        return out[:CAP]

    def vpn_users(self, net_id):
        """How many users are set up on one of the gateway's own WireGuard servers; None when that cannot be read."""
        if not re.match(r"^[0-9A-Za-z-]{8,40}$", str(net_id or "")):      # the gateway's own id for the network: letters, digits, dashes
            return None
        try:
            j = self.call("/proxy/network/v2/api/site/%s/wireguard/%s/users" % (SITE, net_id))
        except Exception:
            return None
        items = j if isinstance(j, list) else (j.get("data") if isinstance(j, dict) else None)
        return len(items) if isinstance(items, list) else None

    def fingerprints(self):
        """Category names from the gateway's fingerprint database, cached for a week."""
        try:
            with open(FP_CACHE, encoding="utf-8") as f:
                c = json.load(f)
            if time.time() - c.get("t", 0) < 7 * 86400:
                return c
        except (OSError, ValueError):
            pass
        c = {"t": int(time.time()) - 6 * 86400, "types": {}, "devs": {}}      # a refusal is remembered for a day
        try:
            j = self.call("/proxy/network/api/fingerprint_devices/0", timeout=40)
        except Exception:
            j = None
        if not isinstance(j, dict):
            try:
                with open(FP_CACHE, "w", encoding="utf-8") as f:
                    json.dump(c, f)
            except OSError:
                pass
            return {}
        types = {str(k): str(v) for k, v in (j.get("dev_type_ids") or {}).items()}
        devs = {}
        for k, v in (j.get("dev_ids") or {}).items():
            if isinstance(v, dict):
                devs[str(k)] = [str(v.get("name") or ""), str(v.get("dev_type_id") or "")]
        c = {"t": int(time.time()), "types": types, "devs": devs}
        try:
            with open(FP_CACHE, "w", encoding="utf-8") as f:
                json.dump(c, f, separators=(",", ":"))
        except OSError as e:
            warn("fingerprint cache: %s" % e)
        return c


    def app_names(self):
        """The gateway's own names for the applications it recognises in traffic ("YouTube", "Google APIs"), by number.

        Kept for a week, like the fingerprints. A refusal is remembered for a day."""
        try:
            with open(APP_NAMES, encoding="utf-8") as f:
                c = json.load(f)
            if time.time() - c.get("t", 0) < 7 * 86400 and isinstance(c.get("apps"), dict):
                return c["apps"]
        except (OSError, ValueError):
            c = {}
        apps = {}
        try:
            for offset in range(0, 20000, 200):
                j = self.call("/proxy/network/integration/v1/dpi/applications?limit=200&offset=%d" % offset, timeout=30)
                data = j.get("data") if isinstance(j, dict) else None
                if not isinstance(data, list):
                    break
                for a in data:
                    if isinstance(a, dict) and isinstance(a.get("id"), int) and a.get("name"):
                        apps[str(a["id"])] = str(a["name"])[:80]
                if len(data) < 200:
                    break
        except Exception as e:
            warn("application names: %s: %s" % (type(e).__name__, e))
            apps = {}
        old = c.get("apps") if isinstance(c.get("apps"), dict) else {}
        out = {"t": int(time.time()) if apps else int(time.time()) - 6 * 86400, "apps": apps or old}
        try:
            tmp = "%s.%d.tmp" % (APP_NAMES, os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(out, f, separators=(",", ":"))
            os.replace(tmp, APP_NAMES)
        except OSError as e:
            warn("application name cache: %s" % e)
        return out["apps"]


# The flow's id is the key it is stored under (flow_key), so it is not kept a second time inside the record.
KEEP = ("action", "direction", "protocol", "service", "risk", "time", "flow_start_time", "flow_end_time", "duration_milliseconds")
EP_KEEP = ("ip", "port", "mac", "client_name", "host_name", "device_name", "device_model", "zone_name", "region", "domains")


def slim(f):
    """Only the parts of a flow record the dashboard uses, so a day of them stays small."""
    g = {k: f[k] for k in KEEP if f.get(k) is not None}
    for side in ("source", "destination"):
        ep = f.get(side) or {}
        s = {k: ep[k] for k in EP_KEEP if ep.get(k) not in (None, "", [])}
        if isinstance(s.get("domains"), list):
            s["domains"] = s["domains"][:1]
        g[side] = s
    td = f.get("traffic_data") or {}
    g["traffic_data"] = {k: td[k] for k in ("bytes_tx", "bytes_rx", "packets_total") if k in td}
    g["policies"] = [{k: p[k] for k in ("type", "name") if p.get(k)} for p in (f.get("policies") or []) if isinstance(p, dict)][:2]
    a = f.get("application")
    if isinstance(a, dict):           # which application the gateway recognised: category and number, as one figure
        try:
            g["app"] = (int(a.get("cat")) << 16) | int(a.get("app"))
        except (TypeError, ValueError):
            pass
    for k in ("in", "out"):
        v = f.get(k) or {}
        g[k] = {"network_name": v["network_name"]} if isinstance(v, dict) and v.get("network_name") else {}
    return g


def flow_time(f):
    return int((f.get("flow_end_time") or f.get("time") or f.get("flow_start_time") or 0) / 1000)


def flow_key(f):
    src, dst = f.get("source") or {}, f.get("destination") or {}
    return str(f.get("id") or "%s>%s:%s@%s" % (src.get("ip"), dst.get("ip"), dst.get("port"), f.get("flow_start_time")))


def load_cache():
    try:
        with gzip.open(CACHE, "rt", encoding="utf-8") as fh:
            c = json.load(fh)
        if isinstance(c, dict) and isinstance(c.get("flows"), dict):
            return c
    except (OSError, ValueError, EOFError, zlib.error) as e:      # a damaged file must not stop every later run
        if os.path.exists(CACHE):
            warn("flow cache unreadable, starting a new one: %s: %s" % (type(e).__name__, e))
    return {"fetched": 0, "flows": {}}


def save_cache(c):
    """Writes the day of flows. Each flow goes through the fast (C) JSON encoder on its own
    and the pieces are streamed into the file, which costs about a sixth of the processor
    time of json.dump() into a gzip file and never holds the whole text in memory."""
    tmp = "%s.%d.tmp" % (CACHE, os.getpid())
    enc = json.JSONEncoder(separators=(",", ":")).encode
    with gzip.open(tmp, "wb", compresslevel=6) as fh:
        fh.write(('{"fetched":%d,"flows":{' % int(c.get("fetched") or 0)).encode("utf-8"))
        buf, first = [], True
        for k, v in c["flows"].items():
            buf.append(("" if first else ",") + enc(k) + ":" + enc(v))
            first = False
            if len(buf) >= 2000:
                fh.write("".join(buf).encode("utf-8"))
                buf = []
        fh.write(("".join(buf) + "}}").encode("utf-8"))
    os.replace(tmp, CACHE)


def gather(gw):
    """The last HOURS of flows: what the cache holds plus what is new since the last run."""
    now = int(time.time())
    start = now - HOURS * 3600
    cache = load_cache()
    since = max(start, int(cache.get("fetched") or 0) - OVERLAP) if cache["flows"] else start
    fresh = gw.flows(since * 1000, now * 1000)
    capped = len(fresh) >= CAP
    flows = cache["flows"]
    for f in fresh:
        flows[flow_key(f)] = slim(f)
    flows = {k: v for k, v in flows.items() if flow_time(v) >= start}
    try:
        save_cache({"fetched": now, "flows": flows})
    except (OSError, ValueError) as e:
        warn("flow cache: %s" % e)
    return flows, capped, [flow_key(f) for f in fresh], start


def host_of(ep):
    d = ep.get("domains") or []
    return (d[0] if d else "").rstrip(".")


def name_of(ep):
    if ep.get("client_name") or ep.get("host_name"):
        return ep.get("client_name") or ep.get("host_name")
    if ep.get("device_name"):
        return ep["device_name"] + " (gateway)"       # the gateway itself, LAN or WAN side
    return ep.get("ip") or "unknown"


def is_external(rem, direction):
    """True when the other end is out on the internet."""
    if direction == "local":
        return False
    zone = rem.get("zone_name") or ""
    if zone:
        return zone == "External"
    return not PRIVATE.match(str(rem.get("ip") or ""))


def bucket_of(cat, names):
    """Which group a device belongs to: first the fingerprint category, then its names."""
    for text in ([cat] if cat else []) + [n for n in names if n]:
        for b, pat in BUCKETS:
            if re.search(pat, text, re.I):
                return b
    return ""


def rate(c, *keys):
    for k in keys:
        v = c.get(k)
        if isinstance(v, (int, float)) and v > 0:
            return int(v)
    return 0


def gateway_facts(gw):
    """Enabled firewall rules, IPS mode and honeypot address from the gateway settings."""
    out = {}
    pols = gw.data("/proxy/network/v2/api/site/%s/firewall-policies" % SITE)
    if pols:
        out["rules"] = sum(1 for p in pols if p.get("enabled") is not False)
    for st in gw.data("/proxy/network/api/s/%s/rest/setting" % SITE):
        if st.get("key") != "ips":
            continue
        mode = str(st.get("ips_mode") or "").lower()
        out["ips"] = {"ips": "on", "ids": "detect only", "disabled": "off", "": ""}.get(mode, mode)
        hp = st.get("honeypot") or []
        if st.get("honeypot_enabled") is not False and isinstance(hp, list):
            ips = [h.get("ip_address") or h.get("ip") for h in hp if isinstance(h, dict)]
            ips = [i for i in ips if i]
            if ips:
                out["honeypot"] = ips[0]
    return out


def client_table(flows, sta, fp):
    """Every device online now, by MAC: its name, group, network and current speed."""
    types, fpdevs = fp.get("types") or {}, fp.get("devs") or {}
    flow_names = {}
    for f in flows:
        for ep in (f.get("source") or {}, f.get("destination") or {}):
            if ep.get("mac") and ep.get("client_name"):
                flow_names[str(ep["mac"]).lower()] = ep["client_name"]
    clients = {}
    for c in sta:
        mac = str(c.get("mac") or "").lower()
        if not mac:
            continue
        alias, host = (c.get("name") or "").strip(), (c.get("hostname") or "").strip()
        fpname = fpdevs.get(str(c.get("dev_id") or ""), ["", ""])[0] or flow_names.get(mac, "")
        if fpname and GENERIC.match(fpname.split(" ")[0]):
            fpname = ""
        cat = types.get(str(c.get("dev_cat") or "")) or ""
        unnamed = not alias and (not host or GENERIC.match(host))
        n = alias or (host if not GENERIC.match(host or "") else "") or fpname or ((c.get("oui") or "Unknown") + " " + mac[-5:])
        clients[mac] = {"n": n, "ip": c.get("ip") or "", "mac": mac, "net": c.get("network") or c.get("network_name") or "",
                        "cat": cat, "b": (bucket_of(cat, [fpname]) or maker_bucket(c.get("oui")) or "No name yet") if unnamed else (bucket_of(cat, [alias, host, fpname, c.get("oui") or ""]) or ("Phones & PCs" if str(c.get("os_name") or "") in ("56",) else "Other devices")),
                        # The gateway counts a client's traffic as the access point or switch port sees it: "rx" is
                        # what the device sent, "tx" what was sent to it. (Checked against an hour of
                        # flows: for every device with a clear direction, the two were this way round.)
                        "rin": rate(c, "tx_bytes-r", "wired-tx_bytes-r"), "rout": rate(c, "rx_bytes-r", "wired-rx_bytes-r"),
                        "out": 0, "in": 0, "flows": 0, "to": defaultdict(int)}
    return clients


def summarise(flows, sta, nets, pf, health, fp, facts=None, capped=False, clients=None):
    if clients is None:
        clients = client_table(flows, sta, fp)
    # ---- the hour's flows ---------------------------------------------------------------
    devices, dests, inbound = {}, {}, {}
    countries = defaultdict(lambda: {"cc": "", "bytes": 0, "flows": 0, "in": 0, "out": 0})
    wans = defaultdict(lambda: {"bytes_in": 0, "bytes_out": 0, "flows": 0})
    recent, total_in, total_out, local, blocked = [], 0, 0, 0, 0
    for f in flows:
        src, dst, td = f.get("source") or {}, f.get("destination") or {}, f.get("traffic_data") or {}
        incoming = f.get("direction") == "incoming"
        dev, remote = (dst, src) if incoming else (src, dst)
        if not is_external(remote, f.get("direction")):
            local += 1            # device to device, or to the gateway itself
            continue
        tx, rx = int(td.get("bytes_tx") or 0), int(td.get("bytes_rx") or 0)
        out_b, in_b = (rx, tx) if incoming else (tx, rx)   # from the house's point of view
        total_out += out_b; total_in += in_b
        act, risk = f.get("action") or "", (f.get("risk") or "").lower()
        if act == "blocked":
            blocked += 1
        wan = ((f.get("in") if incoming else f.get("out")) or {}).get("network_name") or ""
        if wan:
            w = wans[wan]; w["bytes_in"] += in_b; w["bytes_out"] += out_b; w["flows"] += 1
        cc, host, rip = remote.get("region") or "", host_of(remote), remote.get("ip") or ""
        mac = str(dev.get("mac") or "").lower()
        dkey = mac or dev.get("ip") or name_of(dev)
        dname = clients[mac]["n"] if mac in clients else name_of(dev)
        d = devices.setdefault(dkey, {"n": dname, "ip": dev.get("ip") or "", "out": 0, "in": 0, "flows": 0, "to": defaultdict(int)})
        d["out"] += out_b; d["in"] += in_b; d["flows"] += 1; d["to"][host or rip] += out_b + in_b
        if mac in clients:
            cl = clients[mac]; cl["out"] += out_b; cl["in"] += in_b; cl["flows"] += 1; cl["to"][host or rip] += out_b + in_b
        rkey = host or rip
        r = dests.setdefault(rkey, {"h": host, "ip": rip, "cc": cc, "bytes": 0, "flows": 0, "devs": set(), "svc": defaultdict(int), "risk": "", "blocked": 0})
        r["bytes"] += out_b + in_b; r["flows"] += 1; r["devs"].add(d["n"]); r["svc"][f.get("service") or f.get("protocol") or ""] += 1
        if risk in ("high", "medium") and r["risk"] != "high":
            r["risk"] = risk
        if act == "blocked":
            r["blocked"] += 1
        c = countries[cc or "?"]; c["cc"] = cc or "?"; c["bytes"] += out_b + in_b; c["flows"] += 1; c["in" if incoming else "out"] += 1
        port = (dev.get("port") if incoming else dst.get("port")) or 0
        if incoming:
            i = inbound.setdefault(rip, {"ip": rip, "cc": cc, "h": host, "port": port, "to": dname, "flows": 0, "bytes": 0, "act": act})
            i["flows"] += 1; i["bytes"] += out_b + in_b
            if act == "blocked":
                i["act"] = "blocked"
        recent.append({
            "t": int((f.get("flow_end_time") or f.get("time") or 0) / 1000), "dir": "in" if incoming else "out",
            "dev": dname, "dip": dev.get("ip") or "", "rip": rip, "host": host, "cc": cc,
            "svc": f.get("service") or "", "proto": f.get("protocol") or "", "port": port,
            "up": out_b, "down": in_b, "pk": int(td.get("packets_total") or 0), "dur": int((f.get("duration_milliseconds") or 0) / 1000),
            "act": act, "risk": risk, "pol": next((p.get("name") for p in (f.get("policies") or []) if isinstance(p, dict) and p.get("name")), ", ".join(sorted({str(p.get("type") or "").lower() for p in (f.get("policies") or []) if isinstance(p, dict)} - {""}))),
        })
    # ---- groups of devices (every device online, even the quiet ones) --------------------
    groups = {}
    for cl in clients.values():
        if cl["b"] == "Other devices" and "gateway" in cl["n"].lower():
            continue
        g = groups.setdefault(cl["b"], {"g": cl["b"], "clients": 0, "bytes_in": 0, "bytes_out": 0, "flows": 0, "rin": 0, "rout": 0, "nets": defaultdict(int), "devs": []})
        g["clients"] += 1; g["bytes_in"] += cl["in"]; g["bytes_out"] += cl["out"]; g["flows"] += cl["flows"]; g["rin"] += cl["rin"]; g["rout"] += cl["rout"]
        g["nets"][cl["net"]] += 1
        g["devs"].append(cl)
    group_list = []
    for g in sorted(groups.values(), key=lambda x: (x["g"] == "No name yet", x["g"] == "Other devices", -(x["bytes_in"] + x["bytes_out"]), x["g"])):
        g["net"] = max(g["nets"].items(), key=lambda kv: kv[1])[0] if g["nets"] else ""
        g["devs"].sort(key=lambda d: -(d["out"] + d["in"]))
        busiest = g["devs"][0] if g["devs"] else None
        if g["clients"] == 1 and g["g"] not in ("No name yet",):
            g["g"] = busiest["n"]; g["sub"] = busiest["cat"] if busiest["cat"] != busiest["n"] else ""
        elif g["g"] == "No name yet":
            g["warn"] = True; g["sub"] = "name them in UniFi"
        elif busiest and busiest["out"] + busiest["in"]:
            g["sub"] = "busiest: " + busiest["n"]
        g["devs"] = [{"n": d["n"], "ip": d["ip"], "out": d["out"], "in": d["in"], "flows": d["flows"], "cat": d["cat"], "net": d["net"],
                      "top": max(d["to"].items(), key=lambda kv: kv[1])[0] if d["to"] else ""} for d in g["devs"][:GROUP_DEVS]]
        del g["nets"]
        group_list.append(g)
    # ---- networks, WANs, doors, gateway -------------------------------------------------
    wan_names = [n.get("name") for n in nets if n.get("purpose") == "wan" and n.get("name")]
    wan_group = {n.get("name"): n.get("wan_networkgroup") or "" for n in nets if n.get("purpose") == "wan"}
    hw = next((h for h in health if h.get("subsystem") == "wan"), {})
    ups = hw.get("uptime_stats") or {}
    wan_list = []
    for i, name in enumerate(wan_names or sorted(wans)):
        grp = wan_group.get(name) or ("WAN" if i == 0 else "WAN%d" % (i + 1))
        st = ups.get(grp) or {}
        up = True
        if isinstance(st, dict) and st.get("availability") is not None:
            up = float(st.get("availability") or 0) > 0
        elif i == 0 and hw.get("status") in ("error",):
            up = False
        w = wans.get(name, {"bytes_in": 0, "bytes_out": 0, "flows": 0})
        entry = {"name": name, "up": up, "bytes_in": w["bytes_in"], "bytes_out": w["bytes_out"], "flows": w["flows"]}
        if i == 0:
            if hw.get("isp_name"): entry["isp"] = hw["isp_name"]
            if isinstance(hw.get("rx_bytes-r"), (int, float)): entry["rate_in"] = int(hw["rx_bytes-r"]); entry["rate_out"] = int(hw.get("tx_bytes-r") or 0)
            if isinstance(hw.get("latency"), (int, float)): entry["latency"] = int(hw["latency"])
        wan_list.append(entry)
    kinds = {"corporate": "lan", "guest": "guest", "remote-user-vpn": "vpn", "site-vpn": "vpn", "vpn-client": "vpn", "wan": "wan"}
    net_list = []
    for n in nets:
        if n.get("purpose") == "wan" or n.get("enabled") is False or not n.get("name"):
            continue
        members = [c for c in clients.values() if c["net"] == n["name"]]
        net_list.append({"name": n["name"], "kind": kinds.get(n.get("purpose") or "", n.get("purpose") or ""), "clients": len(members),
                         "bytes_in": sum(c["in"] for c in members), "bytes_out": sum(c["out"] for c in members)})
    net_list.sort(key=lambda x: (-x["clients"], x["name"]))
    doors = []
    for p in pf:
        if p.get("enabled") is False or not p.get("dst_port"):
            continue
        port = str(p.get("dst_port"))
        hits = sum(i["flows"] for i in inbound.values() if str(i.get("port") or "") == port)
        to = str(p.get("fwd") or "")
        to_name = next((c["n"] for c in clients.values() if c["ip"] == to), "") or to
        doors.append({"name": p.get("name") or ("Port " + port), "port": port, "proto": str(p.get("proto") or "").replace("_", "+"),
                      "to": to_name + (":" + str(p["fwd_port"]) if p.get("fwd_port") and str(p["fwd_port"]) != port else ""), "hits": hits})
    gateway = {"name": hw.get("gw_name") or next((name_of(x).replace(" (gateway)", "") for f in flows for x in (f.get("source") or {}, f.get("destination") or {}) if x.get("device_name")), ""),
               "model": next((x.get("device_model") for f in flows for x in (f.get("source") or {}, f.get("destination") or {}) if x.get("device_model")), "") or hw.get("gw_version") or ""}
    gateway.update(facts or {})
    gateway["model"] = {"UDMPRO": "UDM Pro", "UDMPROSE": "UDM Pro SE", "UDMPROMAX": "UDM Pro Max", "UDM": "Dream Machine", "UDR": "Dream Router", "UCGMAX": "Cloud Gateway Max", "UXG": "Gateway"}.get(gateway["model"], gateway["model"])
    rate_in = int(hw.get("rx_bytes-r") or 0) or sum(c["rin"] for c in clients.values())
    rate_out = int(hw.get("tx_bytes-r") or 0) or sum(c["rout"] for c in clients.values())
    # ---- flat lists for the other cards ----------------------------------------------
    dev_list = sorted(devices.values(), key=lambda x: -(x["out"] + x["in"]))[:TOP_DEVICES]
    for d in dev_list:
        d["top"] = max(d["to"].items(), key=lambda kv: kv[1])[0] if d["to"] else ""
        del d["to"]
    dest_list = sorted(dests.values(), key=lambda x: -x["bytes"])[:TOP_DEST]
    for r in dest_list:
        r["devs"] = len(r["devs"]); r["svc"] = max(r["svc"].items(), key=lambda kv: kv[1])[0] if r["svc"] else ""
    recent.sort(key=lambda x: -x["t"])
    summary = {"updated": int(time.time()), "hours": HOURS, "flows": len(flows) - local, "local": local, "blocked": blocked,
               "bytes_in": total_in, "bytes_out": total_out, "devices": len(devices), "online": len(clients), "destinations": len(dests),
               "capped": bool(capped), "gateway": gateway, "wan": wan_list, "networks": net_list, "doors": doors}
    if rate_in or rate_out:
        summary["rate_in"], summary["rate_out"] = rate_in, rate_out
    return {
        "state": total_in + total_out, "summary": summary, "groups": group_list,
        "devices": dev_list, "destinations": dest_list,
        "countries": sorted(countries.values(), key=lambda x: -x["bytes"])[:TOP_CC],
        "inbound": sorted(inbound.values(), key=lambda x: -x["flows"])[:TOP_IN],
        "recent": recent[:RECENT],
    }


def vpn_servers(nets):
    """The gateway's own VPN servers, the ones for dialling in to the house: name, kind and port."""
    out = []
    for n in nets or []:
        if n.get("purpose") != "remote-user-vpn" or n.get("enabled") is False:
            continue
        kind = {"wireguard-server": "WireGuard", "openvpn-server": "OpenVPN", "l2tp-server": "L2TP"}.get(n.get("vpn_type") or "", "VPN")
        try:
            port = int(n.get("local_port") or n.get("openvpn_local_port") or 0)
        except (TypeError, ValueError):
            port = 0
        if 0 < port <= 65535:
            out.append({"name": str(n.get("name") or "VPN")[:40], "type": kind, "port": port, "id": str(n.get("_id") or "")})
    return out[:4]


def home_addresses(health, flows):
    """The public addresses the house is known under: the gateway's own, on each of its lines."""
    out = set()

    def add(v):
        try:
            if isinstance(v, str) and v and ipaddress.ip_address(v).is_global:
                out.add(v)
        except ValueError:
            pass

    for h in health or []:
        if h.get("subsystem") == "wan":
            for k, v in h.items():
                if "ip" in k.lower():
                    add(v)
    for f in flows:               # a second line in use shows as the gateway's end of a flow
        for side in ("source", "destination"):
            ep = f.get(side) or {}
            if ep.get("zone_name") == "Gateway":
                add(ep.get("ip"))
    return sorted(out)[:16]


def save_wan(ips):
    """Those addresses in a small file, for netsec_vpn.py: is qBittorrent seen under one of them?
    Readable by its owner only. An empty list never replaces a good one."""
    if not ips:
        return
    tmp = "%s.%d.tmp" % (WAN, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump({"t": int(time.time()), "ips": ips}, fh, separators=(",", ":"))
    os.replace(tmp, WAN)


def edge_feed(flows, pf, capped=False, nets=None, health=None, users=None):
    """Incoming traffic from the internet, for the Defender tab: the last hour one by one, the day as top lists.

    Written to its own small file (EDGE) and read by sensor.network_edge, so the Network flows
    sensor stays under the recorder's 16 KB attribute limit.

    A packet let in at the port of one of the gateway's own VPN servers is kept apart from the
    rest of what was let in. The firewall passes it on purpose, and the VPN then ignores it
    unless it carries a user's key: answered ("c") is a real connection, unanswered ("k") a knock.
    """
    now = int(time.time())
    doors = {str(p.get("dst_port")): (p.get("name") or "") for p in (pf or []) if p.get("enabled") is not False and p.get("dst_port")}
    servers = vpn_servers(nets)
    vports = {s["port"]: s["name"] for s in servers}
    ips, ports, events, vips = {}, defaultdict(int), [], {}
    blocked = allowed = 0
    for f in flows:
        if f.get("direction") != "incoming":
            continue
        src, dst = f.get("source") or {}, f.get("destination") or {}
        rip = src.get("ip") or ""
        if not rip or not is_external(src, "incoming"):
            continue
        act = "b" if (f.get("action") or "") == "blocked" else "a"
        port = int(dst.get("port") or 0)
        t = flow_time(f)
        vk = ""
        if act == "a" and port in vports and (dst.get("zone_name") or "Gateway") == "Gateway":
            vk = "c" if int((f.get("traffic_data") or {}).get("bytes_rx") or 0) > 0 else "k"
        if vk:
            i = vips.setdefault(rip, {"ip": rip, "cc": src.get("region") or "", "k": 0, "c": 0, "last": 0})
            i[vk] += 1
            i["last"] = max(i["last"], t)
        else:
            i = ips.setdefault(rip, {"ip": rip, "cc": src.get("region") or "", "b": 0, "a": 0, "last": 0, "to": ""})
            i[act] += 1
            i["last"] = max(i["last"], t)
            if act == "b":
                blocked += 1
                if port:
                    ports[port] += 1
            else:
                allowed += 1
                i["to"] = doors.get(str(port)) or name_of(dst)
        if t >= now - EDGE_MINUTES * 60:
            e = {"t": t, "ip": rip, "cc": i["cc"], "p": port, "pr": f.get("protocol") or "", "a": act}
            risk = (f.get("risk") or "").lower()
            if risk in ("medium", "high"):
                e["r"] = risk
            if vk:
                e["v"] = vk
                e["to"] = vports[port]
            elif act == "a":
                e["to"] = doors.get(str(port)) or name_of(dst)
            else:
                pol = next((p.get("name") for p in (f.get("policies") or []) if isinstance(p, dict) and p.get("name")), "")
                if pol:
                    e["pol"] = pol          # which protection stopped it, e.g. "Region Blocking"
            events.append(e)
    events.sort(key=lambda e: -e["t"])
    events = events[:EDGE_CAP]
    for e in events:                                            # how often this address came in over the day
        i, v = ips.get(e["ip"]) or {}, vips.get(e["ip"]) or {}
        e["n"] = i.get("b", 0) + i.get("a", 0) + v.get("k", 0) + v.get("c", 0)
    wanted = sorted((i for i in ips.values() if i["b"]), key=lambda i: -i["b"])[:EDGE_TOP]
    admitted = sorted((i for i in ips.values() if i["a"]), key=lambda i: -i["a"])[:EDGE_TOP]
    feed = {
        "updated": now, "minutes": EDGE_MINUTES, "hours": HOURS, "capped": bool(capped), "events": events,
        "wanted": [{"ip": i["ip"], "cc": i["cc"], "n": i["b"], "last": i["last"]} for i in wanted],
        "admitted": [{"ip": i["ip"], "cc": i["cc"], "n": i["a"], "denied": i["b"], "to": i["to"]} for i in admitted],
        "ports": [{"port": p, "n": n} for p, n in sorted(ports.items(), key=lambda kv: -kv[1])[:EDGE_TOP]],
        "stats": {"blocked": blocked, "allowed": allowed, "ips": sum(1 for i in ips.values() if i["b"]), "sources": len(ips)},
    }
    if servers:
        hv = next((h for h in (health or []) if h.get("subsystem") == "vpn"), {})
        active = hv.get("remote_user_num_active")
        top = sorted(vips.values(), key=lambda v: -(v["k"] + v["c"]))[:5]
        feed["vpn"] = {
            "servers": [{"name": s["name"], "type": s["type"], "port": s["port"], "users": (users or {}).get(s["id"])} for s in servers],
            "active": int(active) if isinstance(active, (int, float)) and not isinstance(active, bool) else None,
            "knocks": sum(v["k"] for v in vips.values()), "links": sum(v["c"] for v in vips.values()),
            "sources": len(vips), "last": max((v["last"] for v in vips.values()), default=0),
            "top": [{"ip": v["ip"], "cc": v["cc"], "n": v["k"] + v["c"], "c": v["c"], "last": v["last"]} for v in top],
        }
    return feed


def save_edge(feed):
    tmp = "%s.%d.tmp" % (EDGE, os.getpid())
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(feed, fh, separators=(",", ":"))
    os.replace(tmp, EDGE)


# ---- the day's flows as a database (Flow tab drill-down) --------------------------------
# The Flow tab lets you follow a vessel from the gateway to a group, a device, the places it
# talks to and at last the single connections. That needs every flow of the day, which is far
# too much for a sensor. So the flows are also kept in a small SQLite database beside the
# cache, and netsec_veins.py answers the tab's questions from it. Each run only writes what
# the gateway sent this time and deletes what is older than a day; the cache above stays the
# source of truth, and the database is rebuilt from it whenever the two disagree.
TWO_LEVEL = {"co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "ne.jp", "or.jp",
             "com.br", "com.cn", "com.mx", "co.in", "co.kr", "com.tr", "com.sg", "co.za", "com.hk", "com.tw", "com.ar", "co.il"}


def site_of(host):
    """The part of a host name that names its owner: www.googleapis.com -> googleapis.com."""
    h = (host or "").strip(".").lower()
    if not h or ":" in h or re.fullmatch(r"[0-9.]+", h):
        return h
    p = h.split(".")
    if len(p) <= 2:
        return h
    return ".".join(p[-3:]) if ".".join(p[-2:]) in TWO_LEVEL else ".".join(p[-2:])


def flow_id(key):
    """A flow's key as a 64-bit number, which is what the database is indexed by."""
    return int.from_bytes(hashlib.blake2b(key.encode("utf-8", "replace"), digest_size=8).digest(), "big", signed=True)


VEINS_TABLES = """
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE net (id INTEGER PRIMARY KEY, name TEXT UNIQUE, kind TEXT, live INTEGER DEFAULT 1);
CREATE TABLE grp (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
CREATE TABLE dev (id INTEGER PRIMARY KEY, key TEXT UNIQUE, name TEXT, ip TEXT, mac TEXT, grp INTEGER, net INTEGER, cat TEXT,
                  online INTEGER DEFAULT 0, rin INTEGER DEFAULT 0, rout INTEGER DEFAULT 0, gw INTEGER DEFAULT 0, seen INTEGER DEFAULT 0);
CREATE TABLE place (id INTEGER PRIMARY KEY, key TEXT UNIQUE, host TEXT, site TEXT);
CREATE TABLE app (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE flow (id INTEGER PRIMARY KEY, t INTEGER, dev INTEGER, place INTEGER, dir INTEGER, up INTEGER, down INTEGER,
                   port INTEGER, proto TEXT, svc TEXT, act INTEGER, risk INTEGER, pol TEXT, pk INTEGER, dur INTEGER, cc TEXT, rip TEXT,
                   app INTEGER DEFAULT 0);
CREATE INDEX flow_cube ON flow (dev, place, cc, app, t, up, down, act);
CREATE INDEX flow_t ON flow (t, dev, place, cc, app);
CREATE INDEX flow_in ON flow (t) WHERE dir = 1;
CREATE INDEX flow_place ON flow (place, rip);
CREATE INDEX flow_rip ON flow (rip);
CREATE INDEX place_site ON place (site);
"""
# flow_cube holds everything the tab's totals are added up from, in the order they are grouped
# by, so a day is summed from the index alone, without sorting and without touching the table.
# flow_t is for "the newest connections of ...": it is read backwards in time, and carries the
# things a question can narrow by, so only the rows that are shown are fetched. flow_place and
# flow_rip are for the end of a vessel: one host, then one address.


def veins_sync(flows, fresh_keys, clients, nets, summary, start, pf=(), apps=None, db_path=None):
    """Bring the database in step with this run. flows: the day's flows by key; start: where the day begins;
    pf: the gateway's port forwards; apps: its application names by number.

    A database that cannot be read (a power cut in mid-write, a full disk) is thrown away and
    built again from the flows in hand, once."""
    import sqlite3
    path = db_path or VEINS
    try:
        _veins_write(sqlite3, path, flows, fresh_keys, clients, nets, summary, start, pf, apps)
    except sqlite3.DatabaseError as e:
        warn("flow database unreadable, building a new one: %s: %s" % (type(e).__name__, e))
        for ext in ("", "-wal", "-shm", "-journal"):
            try:
                os.remove(path + ext)
            except OSError:
                pass
        _veins_write(sqlite3, path, flows, fresh_keys, clients, nets, summary, start, pf, apps)


def _veins_write(sqlite3, path, flows, fresh_keys, clients, nets, summary, start, pf, apps):
    now = int(time.time())
    db = sqlite3.connect(path, timeout=15)
    try:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        try:
            row = db.execute("SELECT v FROM meta WHERE k='schema'").fetchone()
        except sqlite3.DatabaseError:
            row = None
        with db:
            if not row or row[0] != str(VEINS_SCHEMA):
                for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
                    db.execute('DROP TABLE IF EXISTS "%s"' % name.replace('"', ""))
                db.executescript(VEINS_TABLES)
                db.execute("INSERT INTO meta VALUES ('schema', ?)", (str(VEINS_SCHEMA),))
        with db:
            # ---- networks and groups: small lists, written again every run ----
            kinds = {"corporate": "lan", "guest": "guest", "remote-user-vpn": "vpn", "site-vpn": "vpn", "vpn-client": "vpn"}
            db.execute("UPDATE net SET live=0")
            for n in nets:
                if n.get("purpose") == "wan" or n.get("enabled") is False or not n.get("name"):
                    continue
                db.execute("INSERT INTO net (name, kind, live) VALUES (?, ?, 1) ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, live=1",
                           (str(n["name"]), kinds.get(n.get("purpose") or "", str(n.get("purpose") or ""))))
            net_ids = dict(db.execute("SELECT name, id FROM net").fetchall())
            grp_ids = dict(db.execute("SELECT name, id FROM grp").fetchall())

            def grp_id(name):
                if name not in grp_ids:
                    grp_ids[name] = db.execute("INSERT INTO grp (name) VALUES (?)", (name,)).lastrowid
                return grp_ids[name]

            # ---- devices online now: name, group, network and speed as the gateway has them ----
            db.execute("UPDATE dev SET online=0, rin=0, rout=0")
            for mac, c in clients.items():
                db.execute("INSERT INTO dev (key, name, ip, mac, grp, net, cat, online, rin, rout, gw, seen) VALUES (?,?,?,?,?,?,?,1,?,?,0,?) "
                           "ON CONFLICT(key) DO UPDATE SET name=excluded.name, ip=excluded.ip, mac=excluded.mac, grp=excluded.grp, net=excluded.net, "
                           "cat=excluded.cat, online=1, rin=excluded.rin, rout=excluded.rout, gw=0, seen=excluded.seen",
                           (mac, str(c["n"]), str(c["ip"]), mac, grp_id(str(c["b"])), net_ids.get(c["net"]), str(c["cat"]), int(c["rin"]), int(c["rout"]), now))
            dev_ids = dict(db.execute("SELECT key, id FROM dev").fetchall())
            place_ids = dict(db.execute("SELECT key, id FROM place").fetchall())

            def dev_id(dev):
                mac = str(dev.get("mac") or "").lower()
                key = mac or dev.get("ip") or name_of(dev)
                if key not in dev_ids:
                    # Not in the list of clients online now: the gateway or another UniFi device (they are
                    # not clients), or something that has left since. Its traffic is part of the day, so it is kept.
                    gw = 1 if dev.get("device_name") and not (dev.get("client_name") or dev.get("host_name")) else 0
                    name = str(dev["device_name"]) if gw else name_of(dev)
                    g = "UniFi gear" if gw else (bucket_of("", [name]) or "Other devices")
                    dev_ids[key] = db.execute("INSERT INTO dev (key, name, ip, mac, grp, net, cat, online, gw, seen) VALUES (?,?,?,?,?,?,'',0,?,?)",
                                              (key, name, str(dev.get("ip") or ""), mac, grp_id(g), None, gw, now)).lastrowid
                return dev_ids[key]

            # A connection that comes in through a port forward is addressed to the gateway, and the
            # gateway's record of it names the gateway as the device. The traffic belongs to the device
            # behind the door (a video stream is the media server's, not the gateway's), so it is counted there.
            by_ip = {str(c["ip"]): mac for mac, c in clients.items() if c.get("ip")}
            doors = {}
            for p in pf or ():
                if isinstance(p, dict) and p.get("enabled") is not False and p.get("dst_port") and by_ip.get(str(p.get("fwd") or "")) in dev_ids:
                    doors[str(p["dst_port"])] = dev_ids[by_ip[str(p["fwd"])]]

            def place_id(host, rip):
                key = host or rip
                if key not in place_ids:
                    place_ids[key] = db.execute("INSERT INTO place (key, host, site) VALUES (?,?,?)", (key, host, site_of(host) or rip)).lastrowid
                return place_ids[key]

            def rows(keys):
                for k in keys:
                    f = flows.get(k)
                    if f is None:
                        continue
                    src, dst, td = f.get("source") or {}, f.get("destination") or {}, f.get("traffic_data") or {}
                    incoming = f.get("direction") == "incoming"
                    dev, remote = (dst, src) if incoming else (src, dst)
                    if not is_external(remote, f.get("direction")):
                        continue                      # device to device, or to the gateway itself
                    tx, rx = int(td.get("bytes_tx") or 0), int(td.get("bytes_rx") or 0)
                    out_b, in_b = (rx, tx) if incoming else (tx, rx)
                    host, rip = host_of(remote), str(remote.get("ip") or "")
                    risk = (f.get("risk") or "").lower()
                    pol = next((p.get("name") for p in (f.get("policies") or []) if isinstance(p, dict) and p.get("name")),
                               ", ".join(sorted({str(p.get("type") or "").lower() for p in (f.get("policies") or []) if isinstance(p, dict)} - {""})))
                    behind = doors.get(str(dev.get("port") or "")) if incoming and dev.get("device_name") and not (dev.get("client_name") or dev.get("host_name")) else None
                    yield (flow_id(k), flow_time(f), behind or dev_id(dev), place_id(host, rip), 1 if incoming else 0, out_b, in_b,
                           int((dev.get("port") if incoming else dst.get("port")) or 0), str(f.get("protocol") or ""), str(f.get("service") or ""),
                           1 if (f.get("action") or "") == "blocked" else 0, {"medium": 1, "high": 2}.get(risk, 0), str(pol or ""),
                           int(td.get("packets_total") or 0), int((f.get("duration_milliseconds") or 0) / 1000), str(remote.get("region") or ""), rip,
                           f.get("app") if isinstance(f.get("app"), int) else 0)

            # ---- flows: what came this run, or everything when the two stores disagree ----
            have = db.execute("SELECT COUNT(*) FROM flow").fetchone()[0]
            expected = int(summary.get("flows") or 0)
            rebuild = have == 0 or abs(have - expected) > max(300, expected // 50)
            if rebuild:
                db.execute("DELETE FROM flow")
            db.executemany("INSERT OR REPLACE INTO flow VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows(flows.keys() if rebuild else fresh_keys))
            if apps and db.execute("SELECT COUNT(*) FROM app").fetchone()[0] != len(apps):
                db.execute("DELETE FROM app")
                db.executemany("INSERT OR REPLACE INTO app VALUES (?, ?)", ((int(k), str(v)) for k, v in apps.items() if str(k).isdigit()))
            db.execute("DELETE FROM flow WHERE t < ?", (start,))
            db.execute("DELETE FROM place WHERE id NOT IN (SELECT DISTINCT place FROM flow)")
            db.execute("DELETE FROM dev WHERE online=0 AND id NOT IN (SELECT DISTINCT dev FROM flow)")
            db.execute("DELETE FROM grp WHERE id NOT IN (SELECT DISTINCT grp FROM dev WHERE grp IS NOT NULL)")
            for k, v in (("updated", str(now)), ("rebuilt", str(now)) if rebuild else ("checked", str(now)),
                         ("summary", json.dumps(summary, separators=(",", ":")))):
                db.execute("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))
    finally:
        db.close()


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            j = json.load(f)
    except (OSError, ValueError):
        return default
    for _ in range(3):                      # unwrap {"result": [...]}, {"list_vlans": {"result": [...]}}
        if not isinstance(j, dict):
            break
        inner = next((j[k] for k in ("result", "data", "list_vlans") if k in j), None)
        if inner is None:
            break
        j = inner
    return j if isinstance(j, (list, dict)) else default


def trust_gateway():
    """Remember the certificate the gateway shows right now (first set-up, or after it really changed)."""
    conn = http.client.HTTPSConnection(HOST, timeout=20, context=tls_context())
    conn.connect()
    seen = hashlib.sha256(conn.sock.getpeercert(binary_form=True) or b"").hexdigest()
    conn.close()
    old = read_pin()
    if old == seen:
        print("The gateway's certificate is the one already remembered:\n  %s" % seen)
        return
    write_pin(seen, "accepted by hand")
    print("Remembered before: %s\nRemembered now:    %s" % (old or "(none)", seen))


def main():
    if "--trust-gateway" in sys.argv[1:]:
        trust_gateway()
        return
    if len(sys.argv) > 2 and sys.argv[1] == "--from-dir":
        d = sys.argv[2]
        flows = load(os.path.join(d, "sample.json"), [])
        by_key, fresh_keys, app_names, vpn_users = None, [], {}, {}
        sta, nets, pf = load(os.path.join(d, "sta.json"), []), load(os.path.join(d, "networks.json"), []), load(os.path.join(d, "portforward.json"), [])
        health = load(os.path.join(d, "health.json"), [])
        health = health if isinstance(health, list) else []
        fp = load(os.path.join(d, "fingerprint.json"), {})
        fp = fp if isinstance(fp, dict) and "types" in fp else {}
        facts = load(os.path.join(d, "facts.json"), {})
        facts = facts if isinstance(facts, dict) else {}
        capped = False
    else:
        key = api_key()
        if not key:
            warn("no API key. Add 'unifi_api_key: <key>' to /config/secrets.yaml"); sys.exit(1)
        gw = Gateway(key)
        by_key, capped, fresh_keys, start = gather(gw)
        flows = list(by_key.values())
        sta = gw.data("/proxy/network/api/s/%s/stat/sta" % SITE)
        nets = gw.data("/proxy/network/api/s/%s/rest/networkconf" % SITE)
        pf = gw.data("/proxy/network/api/s/%s/rest/portforward" % SITE)
        health = gw.data("/proxy/network/api/s/%s/stat/health" % SITE)
        fp = gw.fingerprints() if sta else {}
        facts = gateway_facts(gw)
        app_names = gw.app_names()
        vpn_users = {s["id"]: gw.vpn_users(s["id"]) for s in vpn_servers(nets)}
        gw.close()
        try:
            save_wan(home_addresses(health, flows))
        except Exception as e:  # only the VPN leak check needs it
            warn("home address file: %s: %s" % (type(e).__name__, e))
    try:
        save_edge(edge_feed(flows, pf, capped, nets, health, vpn_users))
    except Exception as e:  # the Defender feed must never cost the Flow tab its data
        warn("edge feed: %s: %s" % (type(e).__name__, e))
    clients = client_table(flows, sta, fp)
    result = summarise(flows, sta, nets, pf, health, fp, facts, capped, clients)
    if by_key is not None:
        try:
            veins_sync(by_key, fresh_keys, clients, nets, result["summary"], start, pf, app_names)
        except Exception as e:  # nor may the drill-down database: the sensor's data comes first
            warn("flow database: %s: %s" % (type(e).__name__, e))
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # keep the last good state in Home Assistant, log the reason
        warn("%s: %s" % (type(e).__name__, e)); sys.exit(1)
