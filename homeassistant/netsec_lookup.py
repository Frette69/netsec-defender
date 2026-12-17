#!/usr/bin/env python3
"""Recent UniFi security events from the gateway's own log, for the alert log.

UniFi tells Home Assistant about a security event by webhook, and that is not reliable:

1. The webhook sometimes arrives with only '"<automation name>" was triggered', with no
   event attached. "Network: security event log" then refreshes
   the sensor "Network security lookup", which runs this script, and takes the event from here.
2. A webhook can also not arrive at all. Every five minutes "Network: check the gateway's log for
   missed events" refreshes the same sensor, and the log automation files any event listed here
   that it never received.

Reads the gateway's own log (system-log, category SECURITY) and, for the signature, port and
country, the traffic-log entry that carries the intrusion-detection match. Prints
{"checked": iso, "minutes": N, "more": events in the window beyond the newest MAX_EVENTS,
 "skipped": events the gateway listed that could not be read at all,
 "events": [entries in the alert log's own shape, newest first]}.
"more" and "skipped" are how this script says that something is missing from "events": the
check automation puts up a notice when either is above zero.

  python3 netsec_lookup.py                 events of the last 6 hours
  python3 netsec_lookup.py --minutes 720   further back (for filling in an older entry by hand)

Each event's details are looked up once and kept in .netsec_lookup_cache.json beside this file, so
the five-minute check costs one small request when nothing is new. An event whose traffic-log
entry is not there yet is tried again until it is 20 minutes old.

A burst of alerts must not stop the check when it matters most. The traffic log is asked once
for each stretch of time, not once per event; the details found are saved after every event; and
a run works for at most BUDGET seconds. Events it did not get to are still listed, with what the
gateway's log says about them, and finished by the next run.

A request that fails ends with exit code 1 and no output. The sensor then reads 'unknown', which
the check automation reports, instead of an empty list that would look like "nothing happened".

The API key is the one netsec_flows.py uses (unifi_api_key in /config/secrets.yaml).
"""
import json, os, re, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import netsec_flows as nf   # noqa: E402  (Gateway, api_key, host_of, PRIVATE, SITE, warn)

LEVEL = {"LOW": ("low", 2), "MEDIUM": ("medium", 5), "HIGH": ("high", 7), "VERY_HIGH": ("very high", 9), "CRITICAL": ("very high", 10)}
MAX_EVENTS = 60               # newest events compared each run; the count beyond them is reported as "more"
DEFAULT_MINUTES = 360
RETRY_UNTIL = 20 * 60         # seconds: keep looking for the traffic-log entry this long
BUDGET = 35                   # seconds a run may spend on traffic-log lookups (the sensor's limit is 60)
WINDOW_BEFORE, WINDOW_AFTER = 240000, 120000    # the stretch of traffic log read around an event, in ms
MAX_STRETCH = 30 * 60000      # events closer together than this share one traffic-log request
CACHE = os.environ.get("NETSEC_LOOKUP_CACHE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), ".netsec_lookup_cache.json")
MAC = re.compile(r"^[0-9a-f]{2}(:[0-9a-f]{2}){5}$")


def iso(ms):
    return time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(ms / 1000))


def when(e):
    """An event's time in milliseconds, or 0 when the gateway gave none that can be read."""
    try:
        t = int(e.get("timestamp") or 0)
        return t if 0 < t < 10**14 else 0
    except (TypeError, ValueError, OverflowError):
        return 0


class Clients:
    """Addresses of the clients that are online: asked for once, and only when an event needs it."""

    def __init__(self, gw):
        self.gw, self.map = gw, None

    def ip(self, ident):
        """An address stays as it is; a MAC becomes that client's address, or '' when it is offline."""
        ident = ident or ""
        if not MAC.match(ident):
            return ident
        if self.map is None:
            self.map = {}
            for c in self.gw.data("/proxy/network/api/s/%s/stat/sta" % nf.SITE):
                if c.get("mac") and c.get("ip"):
                    self.map[str(c["mac"]).lower()] = str(c["ip"])
        return self.map.get(ident, "")


class FlowLog:
    """The traffic log around the events of one run, asked for stretch by stretch.

    plan() takes the times of all events that still need their details and merges the
    stretches that overlap, so twenty alerts in the same few minutes cost one request
    instead of twenty. around(ts) returns the flows near one event, or None when they could
    not be had (request failed, or the run's time is used up).
    """

    def __init__(self, gw, deadline):
        self.gw, self.deadline, self.stretches, self.got = gw, deadline, [], {}

    def plan(self, times):
        out = []
        for ts in sorted(t for t in times if t > 0):
            a, b = ts - WINDOW_BEFORE, ts + WINDOW_AFTER
            if out and a <= out[-1][1] and b - out[-1][0] <= MAX_STRETCH:
                out[-1][1] = max(out[-1][1], b)
            else:
                out.append([a, b])
        self.stretches = out

    def around(self, ts):
        a, b = ts - WINDOW_BEFORE, ts + WINDOW_AFTER
        st = next((x for x in self.stretches if x[0] <= a and b <= x[1]), [a, b])
        key = (st[0], st[1])
        if key not in self.got:
            if time.time() > self.deadline:
                return None                      # out of time: this event is finished by the next run
            try:
                self.got[key] = self.gw.flows(st[0], st[1])
            except nf.CertificateChanged:
                raise
            except Exception as e:
                nf.warn("lookup, traffic log: %s" % e)
                self.got[key] = None
        return self.got[key]


def find_flow(log, ts, src, dst):
    """(the traffic-log entry with the intrusion-detection match for this event or None, True when the log was read)."""
    flows = log.around(ts)
    if flows is None:
        return None, False

    def same(ep, want):
        if not want:
            return True
        return want in (ep.get("ip"), str(ep.get("mac") or "").lower(), str(ep.get("id") or "").lower())

    best = None
    for f in flows:
        if not isinstance(f.get("ips"), dict):
            continue
        s, d = f.get("source") or {}, f.get("destination") or {}
        if not (same(s, src) and same(d, dst)):
            continue
        gap = abs(int(f.get("time") or f.get("flow_start_time") or 0) - ts)
        if best is None or gap < best[0]:
            best = (gap, f)
    return (best[1] if best else None), True


def short(v, n=60):
    """Text from the gateway, cut to a length that keeps the sensor small whatever a device calls itself."""
    return str(v or "")[:n]


def entry(log, e, clients):
    """(entry in the alert log's shape, how complete it is).

    "full"    everything is known, it never needs looking up again
    "partial" the traffic log was read and had no entry for it (yet): tried again until it is RETRY_UNTIL old
    "unread"  the traffic log could not be read this run (request failed, or out of time): always tried again
    """
    p = e.get("parameters") or {}
    ts = int(e.get("timestamp") or 0)
    key = str(e.get("key") or "")
    lvl, score = LEVEL.get(str(e.get("severity") or "").upper(), ("unknown", 0))
    base = {"t": iso(ts), "pol": "", "lip": "", "mac": "", "rip": "", "rname": "", "cc": "", "dir": "", "port": "",
            "proto": "", "act": "", "sc": score, "tester": "", "via": "gateway log"}

    if "HONEYPOT" in key:
        c = p.get("CLIENT") or {}
        mac = str((p.get("MAC") or {}).get("id") or c.get("id") or "").lower()
        dev = short(c.get("hostname") or c.get("name") or mac or "Unknown device")
        return dict(base, k="honeypot", lvl="honeypot", sig=("Honeypot triggered by %s." % (c.get("name") or dev))[:110], dev=dev, mac=mac,
                    lip=clients.ip(mac) if MAC.match(mac) else ""), "full"

    def ident(name):
        v = p.get(name) or {}
        return str(v.get("id") or "").lower()

    src = ident("SRC_IP") or ident("SRC_CLIENT")
    dst = ident("DST_IP") or ident("DST_CLIENT")
    src_name = short((p.get("SRC_CLIENT") or {}).get("hostname") or (p.get("SRC_CLIENT") or {}).get("name"))
    dst_name = short((p.get("DST_CLIENT") or {}).get("hostname") or (p.get("DST_CLIENT") or {}).get("name"))
    f, was_read = find_flow(log, ts, src, dst)
    if f:
        s, d, ips = f.get("source") or {}, f.get("destination") or {}, f.get("ips") or {}
        incoming = f.get("direction") == "incoming"
        local, remote = (d, s) if incoming else (s, d)
        sp, dp = int(s.get("port") or 0), int(d.get("port") or 0)
        td = f.get("traffic_data") or {}
        pol = next((x.get("name") for x in (f.get("policies") or []) if isinstance(x, dict) and x.get("type") == "INTRUSION_PREVENTION" and x.get("name")), "")
        return dict(base, k="threat", lvl=lvl,
                    sig=str(ips.get("signature") or pol or "Threat detected")[:110], pol=short(pol),
                    dev=short(local.get("client_name") or local.get("host_name") or (dst_name if incoming else src_name) or local.get("ip") or "Unknown device"),
                    lip=local.get("ip") or "", mac=str(local.get("mac") or "").lower(), rip=remote.get("ip") or "",
                    rname=nf.host_of(remote)[:60], cc=remote.get("region") or "", dir=str(f.get("direction") or "").lower(),
                    port=str(min(x for x in (sp, dp) if x)) if (sp or dp) else "", proto=short(f.get("protocol"), 12), act=short(f.get("action"), 20),
                    sp=str(sp or ""), dp=str(dp or ""), risk=str(f.get("risk") or "").lower(), sid=str(ips.get("signature_id") or ""),
                    by=str(td.get("bytes_total") or ""), pk=str(td.get("packets_total") or "")), "full"

    # No matching traffic-log entry (yet): say what the gateway's log says and no more.
    # The log names a known client by its MAC, so that is turned into its address where possible.
    src_ip, dst_ip = clients.ip(src), clients.ip(dst)
    src_local = bool(src_name) or bool(MAC.match(src)) or bool(nf.PRIVATE.match(src_ip or src))
    incoming = bool(src) and not src_local
    loc, rem = (dst, src) if incoming else (src, dst)
    loc_ip, rem_ip = (dst_ip, src_ip) if incoming else (src_ip, dst_ip)
    return dict(base, k="threat", lvl=lvl, sig="Threat detected (signature not in the traffic log)",
                dev=(dst_name if incoming else src_name) or loc_ip or loc or "Unknown device",
                lip=loc_ip, mac=loc if MAC.match(loc) else "", rip=rem_ip,
                dir="incoming" if incoming else ("outgoing" if src else "")), ("partial" if was_read else "unread")


def load_cache():
    try:
        with open(CACHE, encoding="utf-8") as fh:
            c = json.load(fh)
        return c if isinstance(c, dict) else {}
    except (OSError, ValueError):
        return {}


def save_cache(c):
    try:
        tmp = "%s.%d.tmp" % (CACHE, os.getpid())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(c, fh, separators=(",", ":"))
        os.replace(tmp, CACHE)
    except OSError as e:
        nf.warn("lookup, cache: %s" % e)


def main():
    minutes = DEFAULT_MINUTES
    if "--minutes" in sys.argv:
        minutes = max(1, int(sys.argv[sys.argv.index("--minutes") + 1]))
    key = nf.api_key()
    if not key:
        nf.warn("lookup: no API key"); sys.exit(1)
    gw = nf.Gateway(key)
    now = int(time.time() * 1000)
    j = gw.call("/proxy/network/v2/api/site/%s/system-log/all" % nf.SITE,
                {"timestampFrom": now - minutes * 60000, "timestampTo": now, "pageNumber": 0, "pageSize": MAX_EVENTS, "categories": ["SECURITY"]})
    if not isinstance(j, dict) or not isinstance(j.get("data"), list):
        raise ValueError("the gateway's log sent a reply without a list of events")
    rows = [x for x in j["data"] if isinstance(x, dict)]
    rows.sort(key=lambda x: -when(x))
    rows = rows[:MAX_EVENTS]
    total = j.get("total_element_count")
    total = total if isinstance(total, int) and total >= len(rows) else len(rows)

    cache, keep, events, clients = load_cache(), {}, [], Clients(gw)
    by_hand = "--minutes" in sys.argv        # a run by hand with another window leaves the sensor's cache alone
    done = lambda eid: isinstance(cache.get(eid), dict) and cache[eid].get("done") and isinstance(cache[eid].get("e"), dict)
    log = FlowLog(gw, time.time() + BUDGET)
    log.plan(when(e) for e in rows if "HONEYPOT" not in str(e.get("key") or "") and not done(str(e.get("id") or "")))
    ids = [str(e.get("id") or "") for e in rows]
    skipped = 0
    for i, e in enumerate(rows):
        eid = ids[i]
        if eid and done(eid):
            events.append(cache[eid]["e"]); keep[eid] = cache[eid]
            continue
        try:
            ent, state = entry(log, e, clients)
        except nf.CertificateChanged:
            raise
        except Exception as ex:
            # One odd event must not hide the others, and must not vanish either: it is listed
            # with what little is known, so the check files it as an alert whose details are missing.
            nf.warn("lookup, event %s: %s: %s" % (eid, type(ex).__name__, ex))
            ts = when(e)
            if not ts:
                skipped += 1                 # not even a time: it cannot be told apart from the next run's copy
                continue
            ent = {"t": iso(ts), "k": "honeypot" if "HONEYPOT" in str(e.get("key") or "") else "threat", "lvl": "unknown",
                   "sig": "The gateway logged a security event that could not be read. See the UniFi log.",
                   "pol": "", "dev": "Unknown device", "lip": "", "mac": "", "rip": "", "rname": "", "cc": "", "dir": "", "port": "",
                   "proto": "", "act": "", "sc": 0, "tester": "", "via": "gateway log"}
            state = "partial"
        events.append(ent)
        if eid:
            age = (now - when(e)) / 1000
            keep[eid] = {"e": ent, "done": state == "full" or (state == "partial" and age > RETRY_UNTIL)}
            if state == "full" and not by_hand:
                # Saved as soon as it is known: if this run is cut short, the next one does not start over.
                # Entries of events not reached yet are carried along unchanged.
                save_cache(dict({x: cache[x] for x in ids[i + 1:] if x in cache}, **keep))
    if not by_hand:
        save_cache(keep)
    gw.close()
    print(json.dumps({"checked": iso(now), "minutes": minutes, "more": max(0, total - len(rows)), "skipped": skipped, "events": events}, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        nf.warn("lookup: %s: %s" % (type(e).__name__, e)); sys.exit(1)
