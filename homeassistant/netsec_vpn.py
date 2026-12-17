#!/usr/bin/env python3
"""qBittorrent's VPN tunnel, for the Defender tab.

Made for a qBittorrent that runs in its own container and sends everything through a VPN
tunnel. The tunnel cannot be looked into from outside that container, but
qBittorrent itself says what matters: how fast data is moving, whether it is connected at all,
and under which address the rest of the world sees it. That address is the test of the tunnel:
it must be the VPN's, never the home's.

    python3 netsec_vpn.py http://192.168.1.20:8080 [name]

prints one JSON object for a command_line sensor ("Network VPN"), every 30 seconds:

    state     up     qBittorrent is online, and not under the home address
              down   qBittorrent runs but has no connection: its tunnel is down (the container
                     lets nothing out past the tunnel)
              leak   the world sees qBittorrent under the HOME address: the tunnel is not in use
              off    qBittorrent does not answer (stopped, or it asks this script for a login)
    status    qBittorrent's own word: connected, firewalled (nobody outside can open a
              connection to it) or disconnected
    dl, ul    bytes a second coming in and going out, right now
    dl_total, ul_total    bytes since qBittorrent started
    exit      the address the world sees; cc its country, when the gateway's log knows it
    leak      true or false, or null when it could not be checked ("why" says what was missing)

One page of qBittorrent is read, /api/v2/transfer/info: the speeds and that address. No torrent
names, no settings. The address on the command line must be a plain http address on the home
network, and a redirect is never followed.
"""
import ipaddress, json, os, re, sqlite3, sys, time, urllib.error, urllib.request

WAN = os.environ.get("NETSEC_WAN_FILE", "/config/.netsec_wan.json")     # the home's own public addresses, written by netsec_flows.py
VEINS = os.environ.get("NETSEC_VEINS_DB", "/config/.netsec_veins.db")   # only asked which country an address is in
WAN_MAX_AGE = 6 * 3600        # a list of home addresses older than this proves nothing
HOME = re.compile(r"^http://(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d{1,5}$")
STATUSES = ("connected", "firewalled", "disconnected")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def num(v, hi=10**15):
    try:
        n = int(v)
        return n if 0 <= n <= hi else 0
    except (TypeError, ValueError, OverflowError):
        return 0


def address(v):
    """The text as an IP address, or None."""
    if not isinstance(v, str) or not v or len(v) > 45:
        return None
    try:
        return ipaddress.ip_address(v.strip())
    except ValueError:
        return None


def home_addresses():
    """The house's own public addresses and how old the list is, or (None, why)."""
    try:
        with open(WAN, encoding="utf-8") as f:
            j = json.load(f)
        age = time.time() - float(j.get("t") or 0)
        ips = {a for a in (address(x) for x in (j.get("ips") or [])) if a}
    except (OSError, ValueError, TypeError, AttributeError):
        return None, "the home address is not on file yet"
    if age > WAN_MAX_AGE or not ips:
        return None, "the home address on file is too old to compare with"
    return ips, ""


def country(ip):
    """Which country the gateway's log puts this address in, or ''."""
    try:
        db = sqlite3.connect("file:%s?mode=ro" % VEINS, uri=True, timeout=1.5)
        try:
            r = db.execute("SELECT cc FROM flow WHERE rip=? AND cc<>'' ORDER BY t DESC LIMIT 1", (ip,)).fetchone()
        finally:
            db.close()
        cc = str(r[0]) if r and r[0] else ""
        return cc if re.match(r"^[A-Za-z]{2}$", cc) else ""
    except sqlite3.Error:
        return ""


def main():
    args = sys.argv[1:]
    if not args or not HOME.match(args[0]):
        sys.stderr.write("netsec_vpn: give qBittorrent's address on the home network, like http://192.168.1.20:8080\n")
        sys.exit(2)
    name = re.sub(r"[^\w .\-]", "", args[1])[:30].strip() if len(args) > 1 else ""
    out = {"state": "off", "name": name or "qBittorrent", "status": "", "dl": 0, "ul": 0, "dl_total": 0, "ul_total": 0,
           "exit": "", "cc": "", "leak": None, "checked": int(time.time()), "why": "", "v": 1}
    try:
        opener = urllib.request.build_opener(NoRedirect)
        with opener.open(args[0] + "/api/v2/transfer/info", timeout=5) as r:
            j = json.loads(r.read(65536).decode("utf-8", "replace"))
        if not isinstance(j, dict):
            raise ValueError("not an object")
    except urllib.error.HTTPError as e:
        out["why"] = "qBittorrent asks for a login from this address" if e.code in (401, 403) else "qBittorrent answered %d" % e.code
        print(json.dumps(out, separators=(",", ":")))
        return
    except (OSError, ValueError) as e:      # URLError and timeouts are OSErrors
        out["why"] = "qBittorrent does not answer"
        print(json.dumps(out, separators=(",", ":")))
        return

    status = j.get("connection_status") if j.get("connection_status") in STATUSES else ""
    out.update(status=status, dl=num(j.get("dl_info_speed"), 10**11), ul=num(j.get("up_info_speed"), 10**11),
               dl_total=num(j.get("dl_info_data")), ul_total=num(j.get("up_info_data")))
    seen = [a for a in (address(j.get("last_external_address_v4")), address(j.get("last_external_address_v6"))) if a and a.is_global]
    if seen:
        out["exit"] = str(seen[0])
        out["cc"] = country(out["exit"])
    home, why = home_addresses()
    if not seen:
        out["why"] = "qBittorrent has not learned its outside address yet"
    elif home is None:
        out["why"] = why
    else:
        out["leak"] = any(a in home for a in seen)
    out["state"] = "leak" if out["leak"] else ("down" if status == "disconnected" else "up")
    print(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
