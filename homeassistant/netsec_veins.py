#!/usr/bin/env python3
"""Answers the Flow tab's questions from the day's flows (/config/.netsec_veins.db).

    python3 netsec_veins.py v1 <span> <inside> <outside> [<option> ...]

span      1 or 24      the last hour, or the last 24 hours
inside    all          every device
          n<id>        one network
          g<net>.<grp> one group of devices on one network
          d<id>        one device
          who          not a question about traffic: look up who owns the address given as outside (see below)
outside   all          everywhere
          one to five of these, joined by commas, each narrowing the one before:
          c:<CC>       one country ("c:?" is traffic with no country)
          p:<number>   one application, by the gateway's number for it
          s:<site>     one site, e.g. s:googleapis.com
          h:<host>     one host name, or one address where no name is known
          a:<address>  one address
options   dir=in|out   which way the tab is walking: deeper into the house, or further out. It decides
                       what branches out next. The other side is listed as well.
          more=<n>     leave out the n biggest branches (the tab's "more" vessel, page by page)
          q=<text>     only places whose name contains this text
          conns=<n>    how many single connections to list (default 40, at most 200)
          skip=<n>     leave out the newest n of them

Walking outward goes site, host, address. An address is the end of a vessel: the answer then says
which devices used it. A level with only one thing in it is stepped over, so a bare address is
reached in one step.

It prints one JSON object and changes nothing: the database is opened read-only. The traffic
script netsec_flows.py writes that database every five minutes.

"who" is the one exception to "changes nothing" and "asks nobody". It asks your DNS for the
address's name and the public address registry (rdap.org, which passes the question on to ARIN,
RIPE and the others) for its owner, and remembers the answer for 30 days in
/config/.netsec_who.json. It runs only when someone clicks "who owns this address" on the tab,
only for public addresses, and sends nothing but that one address.

Home Assistant runs this through the shell_command "netsec_veins", which hands the values over
as separate arguments without a shell. Every argument is checked against a fixed pattern before
it is used, and only ever reaches the database as a bound value.
"""
import ipaddress, json, os, re, sqlite3, sys, time

DB = os.environ.get("NETSEC_VEINS_DB", "/config/.netsec_veins.db")
WHO = os.environ.get("NETSEC_WHO_CACHE", "/config/.netsec_who.json")
SCHEMA = "3"
LIST = 60            # rows in a list; the rest is added up into one "more" line
CONNS, CONNS_MAX = 40, 200
WHO_DAYS, WHO_KEEP = 30, 1500

ONE = r"(c:([A-Za-z]{2}|\?)|p:\d{1,9}|s:[A-Za-z0-9._:\-]{1,120}|h:[A-Za-z0-9._:\-]{1,160}|a:[0-9A-Fa-f.:]{2,45})"
SPAN = re.compile(r"^(1|24)$")
INSIDE = re.compile(r"^(all|who|n\d{1,6}|g\d{1,6}\.\d{1,6}|d\d{1,9})$")
OUTSIDE = re.compile(r"^(all|%s(,%s){0,4})$" % (ONE, ONE))
OPTION = re.compile(r"^(conns=\d{1,3}|skip=\d{1,5}|more=\d{1,5}|dir=(in|out)|q=[A-Za-z0-9._\-]{1,40})$")
SAFE = re.compile(r"^[A-Za-z0-9._:\-]{1,160}$")      # a site or host the tab can ask about again
ADDRESS = re.compile(r"^[0-9A-Fa-f.:]{2,45}$")
DEPTH = {"c": 1, "p": 1, "s": 2, "h": 3, "a": 4}


class Refused(Exception):
    pass


def fail(msg, code=1):
    print(json.dumps({"error": msg}))
    sys.exit(code)


def open_db():
    if not os.path.exists(DB):
        raise Refused("no flow database yet: the traffic script has not written one")
    db = sqlite3.connect("file:%s?mode=ro" % DB.replace("?", "%3f").replace("#", "%23"), uri=True, timeout=5)
    db.execute("PRAGMA query_only=ON")
    row = db.execute("SELECT v FROM meta WHERE k='schema'").fetchone()
    if not row or row[0] != SCHEMA:
        raise Refused("the flow database is being rebuilt in a new layout: try again after the next five-minute run")
    return db


def meta(db):
    m = dict(db.execute("SELECT k, v FROM meta").fetchall())
    try:
        summary = json.loads(m.get("summary") or "{}")
    except ValueError:
        summary = {}
    return int(m.get("updated") or 0), summary if isinstance(summary, dict) else {}


# ---- who owns an address: what was looked up before ------------------------------------------
def tidy(v, n=120):
    return re.sub(r"[\x00-\x1f\x7f]", " ", str(v or ""))[:n].strip()


def who_known():
    try:
        with open(WHO, encoding="utf-8") as f:
            c = json.load(f)
        now = time.time()
        return {k: v for k, v in c.items() if isinstance(v, dict) and now - (v.get("t") or 0) < WHO_DAYS * 86400} if isinstance(c, dict) else {}
    except (OSError, ValueError):
        return {}


def who_label(w):
    """The few words shown beside an address once its owner is known."""
    return tidy((w or {}).get("org") or (w or {}).get("name") or (w or {}).get("ptr") or "", 60)


def is_public(ip):
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False


def view(db, span, inside, outside, opts):
    now = int(time.time())
    updated, summary = meta(db)
    conns, skip, more = opts.get("conns", CONNS), opts.get("skip", 0), opts.get("more", 0)
    known = who_known()
    devs = {r[0]: {"id": r[0], "name": r[1], "ip": r[2], "grp": r[3], "net": r[4], "cat": r[5], "on": r[6], "rin": r[7], "rout": r[8], "gw": r[9]}
            for r in db.execute("SELECT id, name, ip, grp, net, cat, online, rin, rout, gw FROM dev")}
    nets = {r[0]: {"id": r[0], "name": r[1], "kind": r[2], "live": r[3]} for r in db.execute("SELECT id, name, kind, live FROM net")}
    grps = dict(db.execute("SELECT id, name FROM grp").fetchall())
    apps = dict(db.execute("SELECT id, name FROM app").fetchall())
    # A device the gateway has no network for (it is offline and was never seen online) is
    # shown on the network most devices are on, like the old pipes did.
    count = {}
    for d in devs.values():
        if d["net"] in nets:
            count[d["net"]] = count.get(d["net"], 0) + 1
    lan = max(count, key=lambda k: (count[k], -k)) if count else (min(nets) if nets else 0)
    for d in devs.values():
        d["enet"] = d["net"] if d["net"] in nets else lan

    # ---- which flows: every choice narrows the WHERE ----
    where, args = [], []
    if span == 1:
        where.append("f.t >= ?"); args.append(now - 3600)
    me_in, in_kind = {"kind": "all"}, "all"

    def dev_me(d):
        return {"kind": "dev", "id": "d%d" % d["id"], "label": d["name"], "ip": d["ip"], "cat": d["cat"], "on": d["on"] or d["gw"], "rin": d["rin"], "rout": d["rout"], "gw": d["gw"],
                "grp": {"id": "g%d.%d" % (d["enet"], d["grp"] or 0), "label": grps.get(d["grp"], "")},
                "net": {"id": "n%d" % d["enet"], "label": nets.get(d["enet"], {}).get("name", "")}}

    if inside != "all":
        if inside[0] == "d":
            d = devs.get(int(inside[1:]))
            if not d:
                raise Refused("no such device")
            ids, me_in, in_kind = [d["id"]], dev_me(d), "dev"
        elif inside[0] == "n":
            n = int(inside[1:])
            if n not in nets:
                raise Refused("no such network")
            ids = [d["id"] for d in devs.values() if d["enet"] == n]
            me_in, in_kind = {"kind": "net", "id": inside, "label": nets[n]["name"], "sub": nets[n]["kind"]}, "net"
        else:
            n, g = (int(x) for x in inside[1:].split("."))
            if n not in nets or g not in grps:
                raise Refused("no such group")
            ids = [d["id"] for d in devs.values() if d["enet"] == n and d["grp"] == g]
            me_in, in_kind = {"kind": "grp", "id": inside, "label": grps[g], "net": {"id": "n%d" % n, "label": nets[n]["name"]}}, "grp"
        where.append("f.dev IN (%s)" % ",".join(str(int(i)) for i in ids) if ids else "0")
    chosen = {}                                   # the outside choices by kind letter
    for part in ([] if outside == "all" else outside.split(",")):
        kind, val = part[0], part[2:]
        chosen[kind] = val
        if kind == "c":
            where.append("f.cc = ?"); args.append("" if val == "?" else val.upper())
        elif kind == "p":
            where.append("f.app = ?"); args.append(int(val))
        elif kind == "s":
            where.append("f.place IN (SELECT id FROM place WHERE site = ?)"); args.append(val)
        elif kind == "h":
            row = db.execute("SELECT id FROM place WHERE key = ?", (val,)).fetchone()
            where.append("f.place = ?"); args.append(row[0] if row else -1)
        else:
            where.append("f.rip = ?"); args.append(val)
    level = max((DEPTH[k] for k in chosen), default=0)          # 0 nothing, 1 country or app, 2 site, 3 host, 4 address
    if opts.get("q"):
        like = "%" + opts["q"].replace("\\", "").replace("_", "\\_").replace("%", "") + "%"
        where.append("f.place IN (SELECT id FROM place WHERE key LIKE ? ESCAPE '\\' OR site LIKE ? ESCAPE '\\')"); args += [like, like]
    cond = (" WHERE " + " AND ".join(where)) if where else ""
    # the index that fits the narrowest choice: one address, one host, or everything in grouping order
    hint = "flow_rip" if "a" in chosen else "flow_place" if "h" in chosen else "flow_cube"

    # ---- one pass over those flows, added up by device, place, country and application ----
    by_dev, by_site, by_host, by_cc, by_app = {}, {}, {}, {}, {}
    tot = [0, 0, 0, 0]

    def add(table, key):
        e = table.get(key)
        if e is None:
            e = table[key] = [0, 0, 0, 0]
        e[0] += up; e[1] += down; e[2] += n; e[3] += blk

    dev_top, site_top, site_hosts, host_cc, site_cc, site_app, host_app, host_site = {}, {}, {}, {}, {}, {}, {}, {}
    cube = db.execute("SELECT f.dev, f.place, f.cc, f.app, SUM(f.up), SUM(f.down), COUNT(*), SUM(f.act) FROM flow f INDEXED BY %s%s GROUP BY f.dev, f.place, f.cc, f.app" % (hint, cond), args).fetchall()
    need, places = {r[1] for r in cube}, {}
    if len(need) > 900:
        places = {r[0]: (r[1], r[2], r[3]) for r in db.execute("SELECT id, key, host, site FROM place")}
    else:
        ids = list(need)
        for i in range(0, len(ids), 400):
            part = ids[i:i + 400]
            for r in db.execute("SELECT id, key, host, site FROM place WHERE id IN (%s)" % ",".join("?" * len(part)), part):
                places[r[0]] = (r[1], r[2], r[3])

    def bump(table, key, sub, amount):
        t = table.get(key)
        if t is None:
            t = table[key] = {}
        t[sub] = t.get(sub, 0) + amount

    for dev, place, cc, app, up, down, n, blk in cube:
        up, down, n, blk, cc, app = up or 0, down or 0, n or 0, blk or 0, cc or "", app or 0
        key, host, site = places.get(place, ("?", "", "?"))
        tot[0] += up; tot[1] += down; tot[2] += n; tot[3] += blk
        add(by_dev, dev); add(by_site, site); add(by_host, key); add(by_cc, cc); add(by_app, app)
        b = up + down
        bump(dev_top, dev, site, b); bump(site_top, site, dev, b)
        site_hosts.setdefault(site, set()).add(key); host_site[key] = site
        bump(host_cc, key, cc, n); bump(site_cc, site, cc, n)
        if app:
            bump(site_app, site, app, b + 1); bump(host_app, key, app, b + 1)

    def best(table):
        return max(table.items(), key=lambda kv: kv[1])[0] if table else ""

    def stat(e):
        return {"up": e[0], "down": e[1], "n": e[2], "blk": e[3]}

    def app_name(i):
        return apps.get(i, "") if i else ""

    def cut(rows, limit=LIST, leave=0):
        """The biggest rows after the first `leave`, and everything after them as one figure."""
        rows.sort(key=lambda r: -(r["up"] + r["down"]))
        rows, rest = rows[leave:leave + limit], rows[leave + limit:]
        return rows, ({"count": len(rest), "up": sum(r["up"] for r in rest), "down": sum(r["down"] for r in rest), "n": sum(r["n"] for r in rest)} if rest else None)

    def dev_row(i):
        d, e = devs.get(i), by_dev.get(i, [0, 0, 0, 0])
        if not d:
            return dict(stat(e), id="d%d" % i, kind="dev", label="?")
        # the gateway, its switches and access points are not clients: "offline" is never said of them
        return dict(stat(e), id="d%d" % i, kind="dev", label=d["name"], ip=d["ip"], on=d["on"] or d["gw"], rin=d["rin"], rout=d["rout"], cat=d["cat"] or ("UniFi device" if d["gw"] else ""), top=best(dev_top.get(i, {})))

    def place_who(label):
        return who_label(known.get(label)) if label in known else ""

    def site_rows():
        rows = []
        for site, e in by_site.items():
            row = dict(stat(e), kind="site", label=site, hosts=len(site_hosts.get(site, ())), cc=best(site_cc.get(site, {})), app=app_name(best(site_app.get(site, {}))), devs=len(site_top.get(site, {})), who=place_who(site))
            if SAFE.match(site or ""):
                row["id"] = "s:" + site
            td = best(site_top.get(site, {}))
            if td in devs:
                row["top"] = devs[td]["name"]
            rows.append(row)
        return rows

    def host_rows():
        rows = []
        for key, e in by_host.items():
            row = dict(stat(e), kind="host", label=key, cc=best(host_cc.get(key, {})), app=app_name(best(host_app.get(key, {}))), who=place_who(key))
            if SAFE.match(key or ""):
                row["id"] = "h:" + key
            rows.append(row)
        return rows

    def addr_rows():
        rows = []
        for rip, cc, up_, down_, n_, blk_, last, app in db.execute("SELECT f.rip, MAX(f.cc), SUM(f.up), SUM(f.down), COUNT(*), SUM(f.act), MAX(f.t), MAX(f.app) FROM flow f INDEXED BY %s%s GROUP BY f.rip" % (hint, cond), args):
            row = {"up": up_ or 0, "down": down_ or 0, "n": n_ or 0, "blk": blk_ or 0, "kind": "addr", "label": rip or "?", "cc": cc or "", "last": last or 0, "app": app_name(app), "who": place_who(rip)}
            if ADDRESS.match(rip or ""):
                row["id"] = "a:" + rip
            rows.append(row)
        return rows

    # ---- which way are we walking, and what branches out next ----
    walking = opts.get("dir") or ("in" if inside != "all" else "out")
    stepped = {}                                  # levels stepped over because they held a single thing

    def outward():
        """The next level on the outside, or None at the end of the vessel."""
        lvl = level
        if lvl <= 1:
            return "site", site_rows()
        if lvl == 2:
            hosts = host_rows()
            if len(hosts) != 1:
                return "host", hosts
            stepped["host"] = hosts[0]
            lvl = 3
        if lvl == 3:
            addrs = addr_rows()
            if len(addrs) != 1:
                return "addr", addrs
            stepped["addr"] = addrs[0]
        return None

    def inward():
        """The next level inside the house, or None when the inside is down to one device."""
        if in_kind == "dev":
            return None
        if in_kind == "net":
            n, groups = int(inside[1:]), {}
            for i, d in devs.items():
                if d["enet"] != n or ((chosen or opts.get("q")) and i not in by_dev):
                    continue
                e = by_dev.get(i, [0, 0, 0, 0])
                g = groups.setdefault(d["grp"] or 0, {"up": 0, "down": 0, "n": 0, "blk": 0, "devs": 0, "on": 0, "rin": 0, "rout": 0})
                g["up"] += e[0]; g["down"] += e[1]; g["n"] += e[2]; g["blk"] += e[3]; g["devs"] += 1; g["on"] += 1 if d["on"] else 0
                g["rin"] += d["rin"]; g["rout"] += d["rout"]
            return [dict(g, id="g%d.%d" % (n, gid), kind="grp", label=grps.get(gid, "Other devices")) for gid, g in groups.items()]
        if in_kind == "grp":
            n, g = (int(x) for x in inside[1:].split("."))
            return [dev_row(i) for i, d in devs.items() if d["enet"] == n and d["grp"] == g and (not (chosen or opts.get("q")) or i in by_dev)]
        return [dev_row(i) for i in by_dev]

    root = inside == "all" and not chosen and not more and not opts.get("q")
    out = {"v": 1, "updated": updated, "now": now, "span": span, "in": me_in, "tot": stat(tot)}
    out_kind, out_rows = "end", []
    ins = inward()
    o = outward()
    if o:
        out_kind, out_rows = o
    if root:
        fan = "root"
    elif walking == "out":
        fan = "out" if o else ("in" if ins is not None else "leaf")
    else:
        fan = "in" if ins is not None else ("out" if o else "leaf")
    if fan == "in" and not o and in_kind == "all" and len(ins) == 1:
        # the end of a vessel that one device alone used: no fan of one, the two ends are shown together
        only = devs.get(int(ins[0]["id"][1:]))
        if only:
            me_in, fan = dev_me(only), "leaf"
            out["in"] = me_in

    # ---- the inside list ----
    if root:
        tree = {}
        for i, d in devs.items():
            e = by_dev.get(i, [0, 0, 0, 0])
            g = tree.setdefault(d["enet"], {}).setdefault(d["grp"] or 0, {"up": 0, "down": 0, "n": 0, "blk": 0, "devs": 0, "on": 0, "rin": 0, "rout": 0, "busy": ("", -1), "one": i, "m": []})
            g["up"] += e[0]; g["down"] += e[1]; g["n"] += e[2]; g["blk"] += e[3]; g["devs"] += 1; g["on"] += 1 if d["on"] else 0
            g["rin"] += d["rin"]; g["rout"] += d["rout"]
            g["m"].append([d["name"], d["ip"]])       # who is in the group: the tab pins alerts to the right vessel by it
            if e[0] + e[1] > g["busy"][1]:
                g["busy"] = (d["name"], e[0] + e[1])
        net_rows = []
        for nid, n in nets.items():
            groups = []
            for gid, g in tree.get(nid, {}).items():
                busy, one = g.pop("busy"), g.pop("one")
                row = dict(g, id="g%d.%d" % (nid, gid), kind="grp", label=grps.get(gid, "Other devices"), busy=busy[0] if busy[1] > 0 else "")
                if g["devs"] == 1 and one in devs:       # a group of one: the tab shows the device itself
                    row["only"] = {"id": "d%d" % one, "label": devs[one]["name"], "ip": devs[one]["ip"]}
                groups.append(row)
            groups.sort(key=lambda g: (g["label"] in ("No name yet", "Other devices"), -(g["up"] + g["down"]), g["label"]))
            if not groups and not n["live"]:
                continue                      # a network that no longer exists and has nothing left in the day
            net_rows.append({"id": "n%d" % nid, "kind": "net", "label": n["name"], "sub": n["kind"], "groups": groups,
                             "devs": sum(g["devs"] for g in groups), "on": sum(g["on"] for g in groups),
                             "up": sum(g["up"] for g in groups), "down": sum(g["down"] for g in groups), "n": sum(g["n"] for g in groups),
                             "blk": sum(g["blk"] for g in groups), "rin": sum(g["rin"] for g in groups), "rout": sum(g["rout"] for g in groups)})
        net_rows.sort(key=lambda n: (-(n["up"] + n["down"]), -n["devs"], n["label"]))
        out["nets"] = net_rows
    out["ins"], out["ins_more"] = cut([] if root else (ins or []), leave=more if fan == "in" else 0)
    out["outs"], out["outs_more"] = cut(out_rows, leave=more if fan == "out" else 0)
    out["outs_kind"] = out_kind
    out["fan"] = fan
    out["more"] = more
    ccs = [dict(stat(e), kind="cc", label=cc or "?", id="c:" + (cc or "?")) for cc, e in by_cc.items()]
    out["ccs"], out["ccs_more"] = cut(ccs, 12)
    named = [dict(stat(e), kind="app", label=app_name(a) or "Not recognised", **({"id": "p:%d" % a} if a else {})) for a, e in by_app.items()]
    out["apps"], out["apps_more"] = cut(named, 14)

    # ---- where the outside stands: the deepest choice, or the level stepped to ----
    me_out = {"kind": "all"}
    if "c" in chosen:
        me_out = {"kind": "cc", "id": "c:" + chosen["c"], "label": chosen["c"].upper()}
    if "p" in chosen:
        me_out = {"kind": "app", "id": "p:" + chosen["p"], "label": app_name(int(chosen["p"])) or "Not recognised"}
    site = chosen.get("s") or (host_site.get(chosen["h"]) if "h" in chosen else None)
    host = chosen.get("h") or (stepped["host"]["label"] if "host" in stepped else None)
    addr = chosen.get("a") or (stepped["addr"]["label"] if "addr" in stepped else None)
    if not site and (host or addr) and len(by_site) == 1:
        site = next(iter(by_site))
    if not host and addr and len(by_host) == 1:
        host = next(iter(by_host))
    site_ref = {"id": "s:" + site, "label": site} if site and SAFE.match(site) else None
    host_ref = {"id": "h:" + host, "label": host} if host and SAFE.match(host) else None
    if site:
        me_out = {"kind": "site", "id": "s:" + site, "label": site, "app": app_name(best(site_app.get(site, {})))}
    if host:
        me_out = {"kind": "host", "id": "h:" + host, "label": host, "site": site_ref if site != host else None, "app": app_name(best(host_app.get(host, {})))}
    if addr:
        me_out = {"kind": "addr", "id": "a:" + addr, "label": addr, "site": site_ref if site and site != addr else None, "host": host_ref if host and host != addr else None}
        # the end of the vessel: everything known about this address without asking anyone
        acond = cond if "a" in chosen else (cond + (" AND " if cond else " WHERE ") + "f.rip = ?")
        aargs = args if "a" in chosen else args + [addr]
        first, last, cc = db.execute("SELECT MIN(f.t), MAX(f.t), MAX(f.cc) FROM flow f INDEXED BY flow_rip%s" % acond, aargs).fetchone()
        ports = db.execute("SELECT f.port, f.proto, MAX(f.svc), COUNT(*) FROM flow f INDEXED BY flow_rip%s GROUP BY f.port, f.proto ORDER BY 4 DESC LIMIT 6" % acond, aargs).fetchall()
        names = [r[0] for r in db.execute("SELECT DISTINCT p.key FROM flow f INDEXED BY flow_rip JOIN place p ON p.id = f.place%s LIMIT 8" % acond, aargs) if r[0] and r[0] != addr]
        w = known.get(addr)
        end = {"ip": addr, "cc": cc or "", "first": first or 0, "last": last or 0, "names": names, "apps": sorted({app_name(a) for a in by_app if app_name(a)})[:6],
               "devices": len(by_dev), "ports": [{"port": p or 0, "proto": pr or "", "svc": sv or "", "n": c} for p, pr, sv, c in ports],
               "who": None, "public": bool(ADDRESS.match(addr)) and is_public(addr)}
        if w:
            end["who"] = dict({k: tidy(w.get(k), 160) for k in ("ptr", "name", "org", "range", "country", "source")}, t=int(w.get("t") or 0))
        me_out["end"] = end
    out["out"] = me_out

    # ---- the newest single connections ----
    rows = db.execute("SELECT f.t, f.dev, p.key, p.host, f.rip, f.cc, f.svc, f.proto, f.port, f.up, f.down, f.dur, f.act, f.risk, f.pol, f.dir, f.pk, f.app "
                      "FROM flow f INDEXED BY %s JOIN place p ON p.id = f.place%s ORDER BY f.t DESC LIMIT ? OFFSET ?" % ("flow_rip" if "a" in chosen else "flow_t", cond), args + [conns, skip]).fetchall()
    out["conns"] = [{"t": r[0], "dev": devs.get(r[1], {}).get("name", "?"), "did": "d%d" % r[1], "host": r[3], "key": r[2] if SAFE.match(r[2] or "") else "", "rip": r[4], "cc": r[5],
                     "svc": r[6], "proto": r[7], "port": r[8], "up": r[9], "down": r[10], "dur": r[11], "act": "blocked" if r[12] else "allowed",
                     "risk": ("low", "medium", "high")[min(2, max(0, r[13] or 0))], "pol": r[14], "dir": "in" if r[15] else "out", "pk": r[16], "app": app_name(r[17])} for r in rows]
    out["skip"] = skip

    # ---- the whole picture only: the gateway's own figures and what came in from outside ----
    if root:
        out["sum"] = summary
        span_sql, span_args = (" AND f.t >= ?", [now - 3600]) if span == 1 else ("", [])
        inb = db.execute("SELECT f.rip, MAX(f.cc), MAX(p.host), MAX(f.port), MAX(f.dev), COUNT(*), SUM(f.up + f.down), SUM(f.act), MAX(f.t) "
                         "FROM flow f INDEXED BY flow_in JOIN place p ON p.id = f.place WHERE f.dir = 1%s GROUP BY f.rip ORDER BY COUNT(*) DESC LIMIT 40" % span_sql, span_args).fetchall()
        out["inb"] = [{"ip": r[0], "cc": r[1] or "", "host": r[2] or "", "port": r[3] or 0, "to": devs.get(r[4], {}).get("name", "?"), "n": r[5], "bytes": r[6] or 0,
                       "blk": r[7] or 0, "last": r[8]} for r in inb]
        row = db.execute("SELECT COUNT(*), COUNT(DISTINCT f.rip) FROM flow f INDEXED BY flow_in WHERE f.dir = 1 AND f.act = 1%s" % span_sql, span_args).fetchone()
        out["turned"] = {"n": row[0], "ips": row[1]}
    return out


# ---- who owns an address: asking --------------------------------------------------------------
def reverse_name(ip, wait=3.0):
    """The name your DNS has for the address, or "". Given up after a few seconds."""
    import socket, threading
    found = []

    def look():
        try:
            found.append(socket.gethostbyaddr(ip)[0])
        except (OSError, UnicodeError):
            pass
    t = threading.Thread(target=look, daemon=True)
    t.start(); t.join(wait)
    return tidy(found[0], 200) if found else ""


def registry(ip, wait=7):
    """What the public address registry says about the block the address is in."""
    import urllib.request

    class HttpsOnly(urllib.request.HTTPRedirectHandler):       # the registry hands the question on; never to a plain-http address
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return super().redirect_request(req, fp, code, msg, headers, newurl) if str(newurl).startswith("https://") else None

    opener = urllib.request.build_opener(HttpsOnly)
    req = urllib.request.Request("https://rdap.org/ip/%s" % ip, headers={"Accept": "application/rdap+json, application/json", "User-Agent": "netsec-flow/1"})
    with opener.open(req, timeout=wait) as r:
        j = json.loads(r.read(300000).decode("utf-8", "replace"))
        source = re.sub(r"^https://([^/]+)/.*$", r"\1", r.geturl())
    if not isinstance(j, dict):
        return {}
    found = []

    def walk(entities, depth=0):
        """The organisation the block is registered to. People's names are never taken."""
        for e in entities if isinstance(entities, list) else []:
            if not isinstance(e, dict):
                continue
            card = e.get("vcardArray")
            fields = card[1] if isinstance(card, list) and len(card) > 1 and isinstance(card[1], list) else []
            kind = next((f[3] for f in fields if isinstance(f, list) and len(f) > 3 and f[0] == "kind"), "")
            fn = next((f[3] for f in fields if isinstance(f, list) and len(f) > 3 and f[0] == "fn"), "")
            roles = e.get("roles") if isinstance(e.get("roles"), list) else []
            if fn and str(kind).lower() != "individual" and ("registrant" in roles or str(kind).lower() == "org"):
                found.append(tidy(fn))
            if depth < 2:
                walk(e.get("entities"), depth + 1)
    walk(j.get("entities"))
    cidrs = j.get("cidr0_cidrs") if isinstance(j.get("cidr0_cidrs"), list) else []
    block = next(("%s/%s" % (c.get("v4prefix") or c.get("v6prefix"), c.get("length")) for c in cidrs if isinstance(c, dict) and (c.get("v4prefix") or c.get("v6prefix"))), "")
    if not block and j.get("startAddress") and j.get("endAddress"):
        block = "%s to %s" % (j["startAddress"], j["endAddress"])
    return {"name": tidy(j.get("name")), "org": found[0] if found else "", "range": tidy(block, 100), "country": tidy(j.get("country"), 4), "source": tidy(source, 60)}


def who(outside):
    if not re.fullmatch(r"a:[0-9A-Fa-f.:]{2,45}", outside):
        fail("that is not an address", 2)
    ip = outside[2:]
    if not is_public(ip):
        fail("that address is not a public one, so no registry knows it")
    ip = str(ipaddress.ip_address(ip))
    cache = who_known()
    if ip in cache and (cache[ip].get("org") or cache[ip].get("name") or cache[ip].get("ptr") or time.time() - cache[ip].get("t", 0) < 3600):
        print(json.dumps({"who": dict(cache[ip], ip=ip, kept=True)}, separators=(",", ":")))
        return
    entry = {"t": int(time.time()), "ptr": reverse_name(ip), "name": "", "org": "", "range": "", "country": "", "source": ""}
    try:
        entry.update(registry(ip))
    except Exception as e:      # no answer from the registry is an answer too: say so, keep the name DNS gave
        entry["error"] = "the address registry did not answer (%s)" % type(e).__name__
    cache[ip] = {k: v for k, v in entry.items() if k != "error"}
    if len(cache) > WHO_KEEP:
        for k in sorted(cache, key=lambda k: cache[k].get("t", 0))[:len(cache) - WHO_KEEP]:
            del cache[k]
    try:
        tmp = "%s.%d.tmp" % (WHO, os.getpid())
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cache, f, separators=(",", ":"))
        os.replace(tmp, WHO)
    except OSError:
        pass
    print(json.dumps({"who": dict(entry, ip=ip, kept=False)}, separators=(",", ":")))


def main(argv):
    if len(argv) < 5 or argv[1] != "v1":
        fail("usage: netsec_veins.py v1 <1|24> <inside> <outside> [dir=in|out] [more=<n>] [q=<text>] [conns=<n>] [skip=<n>]", 2)
    span, inside, outside = argv[2], argv[3], argv[4]
    words = [o for a in argv[5:] for o in a.split()]
    if not SPAN.match(span) or not INSIDE.match(inside) or not OUTSIDE.match(outside) or len(words) > 5 or not all(OPTION.match(o) for o in words):
        fail("that question is not one this script answers", 2)
    if inside == "who":
        return who(outside)
    opts = {}
    for o in words:
        k, v = o.split("=", 1)
        opts[k] = v if k in ("dir", "q") else int(v)
    opts["conns"] = max(0, min(CONNS_MAX, opts.get("conns", CONNS)))
    try:
        db = open_db()
        try:
            out = view(db, int(span), inside, outside, opts)
        finally:
            db.close()
    except Refused as e:
        fail(str(e))
    except sqlite3.Error as e:
        fail("the flow database could not be read (%s)" % type(e).__name__)
    print(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main(sys.argv)
