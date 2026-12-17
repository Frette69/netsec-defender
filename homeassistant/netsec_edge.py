#!/usr/bin/env python3
"""Network edge for the Defender tab.

Two sources describe traffic arriving from the internet, and neither is complete alone:

  the gateway's firewall log   everything the default "Block All Traffic" rule stops, plus port
                               forwards letting a connection in. Kept by the netsec-edge listener
                               (http://127.0.0.1:5515 unless secrets.yaml has a line
                               netsec_listener: http://<address>:5515), live.
  the gateway's traffic log    what Region Blocking stops, and every connection let in, with
                               countries. Written every 5 minutes by netsec_flows.py to
                               /config/.netsec_edge.json. It also names the gateway's own VPN
                               servers and counts the knocks on their ports ("vpn").

This script merges them and prints one JSON object for a command_line sensor:

  python3 netsec_edge.py             the merged picture for sensor "Network edge": totals, top
                                     addresses and ports, and a sample of the last hour.
                                     Home Assistant calls it every minute; the heavy lists are
                                     only rebuilt when the traffic log has new data or after
                                     5 minutes, so the database is not filled with near-copies.
  python3 netsec_edge.py --counter   the listener's running total for sensor "Network edge
                                     blocked", every minute: the exact count the tab uses when
                                     it has no live connection.
"""
import ipaddress, json, os, sys, time, urllib.request

FLOW_FILE = os.environ.get("NETSEC_EDGE_FILE", "/config/.netsec_edge.json")
CACHE = os.environ.get("NETSEC_EDGE_CACHE", "/config/.netsec_edge_merged.json")
COUNTER = os.environ.get("NETSEC_EDGE_COUNTER", "/config/.netsec_edge_counter.json")


def _secret(name, path=os.environ.get("NETSEC_SECRETS", "/config/secrets.yaml")):
    """One plain value from secrets.yaml (name: value), or "" when it is not there."""
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                k, sep, v = line.partition(":")
                if sep and k.strip() == name:
                    return v.split(" #")[0].strip().strip("\"'")
    except OSError:
        pass
    return ""


# Where the netsec-edge listener answers. Only plain http on a named host is accepted.
LISTENER = (os.environ.get("NETSEC_LISTENER") or _secret("netsec_listener") or "http://127.0.0.1:5515").rstrip("/")
if not LISTENER.startswith(("http://", "https://")):
    LISTENER = "http://127.0.0.1:5515"
SCHEMA = 3
REFRESH = 300          # seconds before the merged lists are rebuilt even without new traffic-log data
FLOW_STALE = 900       # seconds without a new traffic-log file before its last-hour events stop counting
TOP = 8                # rows in each top list
RECENT = 45            # firewall-log entries sampled from the last hour
FLOW_EVENTS = 30       # traffic-log entries kept from the last hour
SILENT = 180           # seconds without a line from the gateway before the live feed counts as stopped


def get(path, timeout=4):
    try:
        with urllib.request.urlopen(LISTENER + path, timeout=timeout) as r:
            j = json.loads(r.read().decode("utf-8"))
        return j if isinstance(j, dict) else None
    except Exception:
        return None


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            j = json.load(f)
        return j if isinstance(j, dict) else None
    except (OSError, ValueError):
        return None


def write(path, obj):
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, separators=(",", ":"))
        os.replace(tmp, path)
    except OSError:
        pass


def num(v):
    """A whole number from a value that should be one; anything else counts as 0."""
    try:
        n = int(v)
        return n if -10**12 < n < 10**12 else 0
    except (TypeError, ValueError, OverflowError):
        return 0


def port_of(v):
    """A port number from 1 to 65535, or None. A list entry without one is left out, not allowed to stop the script."""
    if isinstance(v, bool):
        return None
    if isinstance(v, str) and v.isdigit() and len(v) <= 5:
        v = int(v)
    return v if isinstance(v, int) and 0 < v <= 65535 else None


def is_ip(v):
    if not isinstance(v, str) or not v or len(v) > 45:
        return False
    try:
        ipaddress.ip_address(v)
        return True
    except ValueError:
        return False


def rows(v):
    """The entries of a list that are records whose address really is an IP address."""
    return [r for r in (v if isinstance(v, list) else []) if isinstance(r, dict) and is_ip(r.get("ip"))]


def vpn_block(v):
    """The gateway's own VPN servers and who knocked on them, as netsec_flows.py wrote it. None when there are none."""
    if not isinstance(v, dict):
        return None
    servers = []
    for s in (v.get("servers") if isinstance(v.get("servers"), list) else [])[:4]:
        if isinstance(s, dict) and port_of(s.get("port")):
            servers.append({"name": str(s.get("name") or "")[:40], "type": str(s.get("type") or "")[:20], "port": port_of(s.get("port")),
                            "users": num(s.get("users")) if s.get("users") is not None else None})
    if not servers:
        return None
    return {"servers": servers, "active": num(v.get("active")) if v.get("active") is not None else None,
            "knocks": num(v.get("knocks")), "links": num(v.get("links")), "sources": num(v.get("sources")), "last": num(v.get("last")),
            "top": [{"ip": r["ip"], "cc": str(r.get("cc") or "")[:8], "n": num(r.get("n")), "c": num(r.get("c")), "last": num(r.get("last"))} for r in rows(v.get("top"))[:5]]}


def counter():
    now = int(time.time())
    s = get("/status")
    if s and isinstance(s.get("cb"), int):
        age = now - int(s.get("last_rx") or 0)
        out = {"state": s["cb"], "let_in": int(s.get("ca") or 0), "blocked_1h": int(s.get("blocked1h") or 0),
               "ips_1h": int(s.get("ips1h") or 0), "ok": age < SILENT, "rx_age": age if s.get("last_rx") else None,
               "since": s.get("record_since"), "v": s.get("v"), "down": False}
        write(COUNTER, out)
    else:
        out = read(COUNTER)
        if not out:
            sys.stderr.write("netsec_edge: the listener does not answer and no earlier count is saved\n")
            sys.exit(1)
        out = dict(out, ok=False, down=True)
    print(json.dumps(out, separators=(",", ":")))


def merged():
    now = int(time.time())
    flow = read(FLOW_FILE) or {}
    cache = read(CACHE)
    if (cache and cache.get("schema") == SCHEMA and cache.get("flow_updated") == flow.get("updated")
            and now - int(cache.get("updated") or 0) < REFRESH):
        print(json.dumps(cache, separators=(",", ":")))
        return
    lis = get("/summary?recent=%d&top=%d" % (RECENT, TOP + 4))
    fstats = flow.get("stats") if isinstance(flow.get("stats"), dict) else {}
    # How old the traffic-log half is. When netsec_flows.py stops working its last file stays
    # behind: the events in it are then no longer "the last hour", and the tab must be able to
    # say so instead of showing old region blocks as current.
    flow_age = (now - num(flow.get("updated"))) if flow.get("updated") else None
    flow_stale = flow_age is None or flow_age > FLOW_STALE
    fevents = [e for e in rows(flow.get("events")) if num(e.get("t")) >= now - 3600]
    cc = {}
    for r in fevents + rows(flow.get("wanted")) + rows(flow.get("admitted")):
        if isinstance(r.get("cc"), str) and r["cc"]:
            cc[r["ip"]] = r["cc"][:8]

    # Nothing below trusts the shape of what it reads: a list entry that is not as expected is
    # left out. One bad entry used to stop this script, and with it the whole Defender sensor.
    wanted = {}
    for r in rows(flow.get("wanted")):
        wanted[r["ip"]] = {"ip": r["ip"], "cc": cc.get(r["ip"], ""), "n": num(r.get("n")), "last": num(r.get("last")), "by": "region"}
    ports = {}
    for r in (flow.get("ports") if isinstance(flow.get("ports"), list) else []):
        p = port_of(r.get("port")) if isinstance(r, dict) else None
        if p:
            ports[p] = ports.get(p, 0) + num(r.get("n"))
    if lis:
        for r in rows(lis.get("wanted")):
            w = wanted.get(r["ip"])
            if w:
                w["n"] += num(r.get("n")); w["last"] = max(w["last"], num(r.get("last"))); w["by"] = "both"
            else:
                wanted[r["ip"]] = {"ip": r["ip"], "cc": cc.get(r["ip"], ""), "n": num(r.get("n")), "last": num(r.get("last")), "by": "fw"}
        for r in (lis.get("ports") if isinstance(lis.get("ports"), list) else []):
            p = port_of(r.get("port")) if isinstance(r, dict) else None
            if p:
                ports[p] = ports.get(p, 0) + num(r.get("n"))

    fw24 = num(lis.get("blocked24")) if lis else 0
    region24 = num(fstats.get("blocked"))
    region1h = sum(1 for e in fevents if e.get("a") == "b")
    recent = []
    for e in (lis.get("recent") if lis and isinstance(lis.get("recent"), list) else []):
        if not isinstance(e, dict) or e.get("a") != "b":
            continue                       # let-in traffic comes from the traffic log, which knows the country and the target
        ip = e.get("ip")                   # '' for a line that stands for many addresses at once
        if ip != "" and not is_ip(ip):
            continue
        if ip and not e.get("cc") and cc.get(ip):
            e["cc"] = cc[ip]
        recent.append(e)
    rx_age = (now - num(lis.get("last_rx"))) if lis and lis.get("last_rx") else None
    drops = lis.get("drops") if lis and isinstance(lis.get("drops"), int) else None
    out = {
        "schema": SCHEMA, "updated": now, "flow_updated": flow.get("updated"), "minutes": 60, "hours": 24,
        "since": lis.get("since") if lis else None,
        "blind": num(lis.get("blind24")) if lis else None,            # seconds of the last 24 h the firewall log was not recorded
        # drops: log lines the server threw away before the listener could read them (0 is the normal state)
        "live": {"ok": bool(lis) and rx_age is not None and rx_age < SILENT, "down": not lis, "rx_age": rx_age, "v": lis.get("v") if lis else None, "drops": drops},
        "cum": {"b": num(lis.get("cb")), "a": num(lis.get("ca"))} if lis else None,
        "stats": {
            "blocked": fw24 + region24, "blocked_fw": fw24, "blocked_region": region24,
            "blocked_1h": (num(lis.get("blocked1h")) if lis else 0) + region1h,
            "ips": (num(lis.get("ips24")) if lis else 0) + num(fstats.get("ips")),
            "allowed": num(fstats.get("allowed")),
            # blocked events whose address the listener did not keep (its memory limits): counted in "blocked", absent from "ips"
            "unlisted": num(lis.get("other24")) if lis else 0,
            # the traffic-log half: how old it is, whether it is too old to trust, and whether the gateway had more than was fetched
            "flow_age": flow_age, "flow_stale": flow_stale, "flow_capped": bool(flow.get("capped")),
        },
        "wanted": sorted(wanted.values(), key=lambda x: -x["n"])[:TOP],
        "ports": [{"port": p, "n": n} for p, n in sorted(ports.items(), key=lambda kv: -kv[1])[:TOP]],
        "admitted": rows(flow.get("admitted"))[:TOP],
        "events": fevents[:FLOW_EVENTS],
        "recent": recent[:RECENT],
        "vpn": vpn_block(flow.get("vpn")),
    }
    # Home Assistant's database refuses attributes above 16 KB: shed the oldest samples first.
    while len(json.dumps(out, separators=(",", ":"))) > 14000 and (out["recent"] or out["events"]):
        (out["recent"] if len(out["recent"]) >= len(out["events"]) else out["events"]).pop()
    if lis:
        write(CACHE, out)                  # a result built while the listener did not answer is not kept: the next run asks again
    print(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    counter() if "--counter" in sys.argv[1:] else merged()
