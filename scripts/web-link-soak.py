#!/usr/bin/env python3
"""Count how a runner's device links began and ended over a window (ov-1518).

Reads farcoolerd's own log (and its rotated copies) and nothing else. It keeps
only the lines the runner writes about links, sessions and its own restarts,
so a key, token or message never reaches the report: the client id is shown
as a short prefix and a hash, and no other field of a line is printed.

    python3 scripts/web-link-soak.py --since 2026-12-03T14:05Z --hours 2

A link that ends is a drop when the page gave up on it (probe-timeout,
silence), or when the far end went away (socket-close) and the same client
began another link within --reconnect seconds of the end, on either side:
after it (the page came back) or before it (the page replaced a link that was
still open, and the old one closed later). A begin before the end counts only
if another link of that client was already open when it began, so a lone
link's own begin never makes it a drop. The log names no link, only its
client: while a second link of that client stays open (a second tab), a link
that ends within --reconnect of its own begin reads as replaced. A socket-close with no begin near it is a page
that was closed; sign-out and revoked were asked for. A socket-close whose
idle_ms is at least --silent-ms is marked silent: the far end had stopped
sending before the socket closed, which a page closed on purpose doesn't do. A runner
restart ends every link without an end line; restarts are counted on their
own, never as drops. The log before --since is replayed only to learn which
links were already open, so a link begun before the window still counts. The runner's own socket to the relay is counted apart too:
a listen that no restart explains is a reconnect, and its time is printed so a
page's drop can be laid beside it. Beside each reconnect stand the closes and
failed dials logged since the socket was last up, with their cause (dial-timeout,
dial-error, http-<status>, read-error, write-error, pong-timeout, relay-close,
runner-stop) and how long the socket had been up (ov-1610). A runner older than
ov-1610 logs no cause, and its reconnects say so.
"""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import re
import sys

LOG_DIR = Path.home() / "Library/Logs/com.farcooler.FarCoolerCanary"
ANSI = re.compile(r"\x1b\[[0-9;]*m")
STAMP = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)Z\s")
FIELD = re.compile(r"\b(client|cause|reason|idle_ms|client_idle_ms|status|up_ms|code)=(\S+)")
GAVE_UP = {"probe-timeout", "silence"}
ASKED = {"sign-out", "revoked"}

BEGAN = "a device session began"
ENDED = "a device session ended"
RESTART = "farcoolerd listening"
WEB_CONNECTED = "web session connected"
WEB_REFUSED = "refused a web session"
RELAY_REFUSED = "the relay refused this runner's token"
RELAY_LISTENING = "listening for web sessions through the relay"
RELAY_CLOSED = "the relay socket closed"


def parse_time(text):
    text = text.rstrip("Z")
    if len(text) == 16:
        text += ":00"
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


def short(client):
    digest = hashlib.sha256(client.encode()).hexdigest()[:6]
    return f"{client[:12]}…{digest}"


def events(lines):
    """Yield (time, kind, fields) for the lines this report reads."""
    for raw in lines:
        line = ANSI.sub("", raw)
        stamp = STAMP.match(line)
        if not stamp:
            continue
        for kind, marker in (("began", BEGAN), ("ended", ENDED), ("restart", RESTART),
                             ("web-connected", WEB_CONNECTED), ("web-refused", WEB_REFUSED),
                             ("relay-refused", RELAY_REFUSED), ("relay-listening", RELAY_LISTENING),
                             ("relay-closed", RELAY_CLOSED)):
            if marker in line:
                fields = dict(FIELD.findall(line)) if kind in ("began", "ended", "relay-refused", "relay-closed") else {}
                yield parse_time(stamp.group(1)), kind, fields
                break


def read_logs(directory):
    paths = sorted(directory.glob("farcoolerd.log*"), key=lambda p: p.stat().st_mtime)
    for path in paths:
        with path.open(errors="replace") as f:
            yield from f


def iso(when):
    return when.isoformat().replace("+00:00", "Z")


def relay_close(when, fields):
    def number(name):
        return int(fields[name]) if fields.get(name, "").isdigit() else None
    return {"at": iso(when), "cause": fields.get("cause", "?"),
            "up_ms": number("up_ms"), "code": number("code")}


def report(evts, since, until, reconnect, silent_ms=25000):
    evts = sorted((e for e in evts if e[0] < until), key=lambda e: e[0])
    # The log before the window says which links were open when it began, and
    # whether the relay socket was up: replay it for that state alone.
    listening = True  # with no restart seen, the runner was already listening
    open_links = {}  # client -> links open now
    replacing = {}   # client -> times of begins made while another link was open
    closes = []      # relay closes since its socket was last up
    for when, kind, fields in (e for e in evts if e[0] < since):
        if kind == "restart":
            listening, open_links, replacing, closes = False, {}, {}, []
        elif kind == "relay-listening":
            listening, closes = True, []
        elif kind == "relay-closed":
            closes.append(relay_close(when, fields))
        elif kind in ("began", "ended"):
            client = short(fields.get("client", "?"))
            n = open_links.get(client, 0)
            if kind == "began" and n > 0:
                replacing.setdefault(client, []).append(when)
            open_links[client] = n + 1 if kind == "began" else max(n - 1, 0)
    open_at_start = {k: v for k, v in open_links.items() if v}
    evts = [e for e in evts if e[0] >= since]
    clients = {}
    counts = {"restarts": 0, "web_connected": 0, "web_refused": 0, "relay_refused": 0,
              "relay_listening": 0, "relay_reconnects": 0}
    reconnects = []
    relay_closes = []
    drops = []
    for i, (when, kind, fields) in enumerate(evts):
        if kind == "restart":
            # A restart ends every link without an end line.
            counts["restarts"] += 1
            listening, open_links, replacing, closes = False, {}, {}, []
            continue
        if kind == "relay-closed":
            closes.append(relay_close(when, fields))
            relay_closes.append(closes[-1])
            continue
        if kind == "relay-listening":
            if listening:
                counts["relay_reconnects"] += 1
                reconnects.append({"at": iso(when), "after": closes})
            listening, closes = True, []
        if kind in ("web-connected", "web-refused", "relay-refused", "relay-listening"):
            counts[kind.replace("-", "_")] += 1
            continue
        client = short(fields.get("client", "?"))
        c = clients.setdefault(client, {"began": 0, "ended": 0, "causes": {}, "idle_ms": [],
                                        "drops": 0, "silent": 0})
        if kind == "began":
            c["began"] += 1
            if open_links.get(client, 0) > 0:
                replacing.setdefault(client, []).append(when)
            open_links[client] = open_links.get(client, 0) + 1
            continue
        c["ended"] += 1
        open_links[client] = max(open_links.get(client, 0) - 1, 0)
        cause = fields.get("cause", "?")
        c["causes"][cause] = c["causes"].get(cause, 0) + 1
        idle = int(fields["idle_ms"]) if fields.get("idle_ms", "").isdigit() else None
        c["idle_ms"].append(idle)
        silent = cause == "socket-close" and idle is not None and idle >= silent_ms
        c["silent"] += silent
        came_back = any(
            k == "began" and short(f.get("client", "?")) == client
            and (w - when).total_seconds() <= reconnect
            for w, k, f in evts[i + 1:]
        )
        replaced = any(0 <= (when - w).total_seconds() <= reconnect
                       for w in replacing.get(client, []))
        if cause in GAVE_UP or (cause not in ASKED and (came_back or replaced)):
            c["drops"] += 1
            drops.append({"at": iso(when), "client": client,
                          "cause": cause, "idle_ms": idle,
                          "client_idle_ms": fields.get("client_idle_ms"),
                          "came_back": came_back, "replaced": replaced, "silent": silent})
    for name, c in clients.items():
        c["open_at_start"] = open_at_start.get(name, 0)
        c["open_at_end"] = open_links.get(name, 0)
    relay_causes = {}
    for c in relay_closes:
        relay_causes[c["cause"]] = relay_causes.get(c["cause"], 0) + 1
    return {"since": iso(since), "until": iso(until),
            "clients": clients, "drops": drops,
            "relay_reconnect_at": [x["at"] for x in reconnects],
            "relay_reconnect_after": reconnects,
            "relay_closes": relay_closes, "relay_close_causes": relay_causes, **counts}


def say_close(c):
    code = "" if c["code"] is None else f" code {c['code']}"
    up = "?" if c["up_ms"] is None else f"{c['up_ms'] / 1000:g} s"
    return f"{c['cause']}{code} at {c['at']} (up {up})"


def render(r):
    out = [f"Window {r['since']} to {r['until']}",
           f"runner restarts {r['restarts']}; web sessions connected {r['web_connected']}, "
           f"refused {r['web_refused']}; relay refused the runner {r['relay_refused']} times, "
           f"listening began {r['relay_listening']} times, "
           f"{r['relay_reconnects']} without a restart"]
    if r["relay_closes"]:
        out.append("relay socket closes and failed dials: " + ", ".join(
            f"{k} {v}" for k, v in sorted(r["relay_close_causes"].items())))
    for x in r["relay_reconnect_after"]:
        after = ", ".join(map(say_close, x["after"])) or "a close with no logged cause"
        out.append(f"relay reconnect at {x['at']} after {after}")
    if not r["clients"]:
        out.append("no device session began or ended in this window")
    for name, c in sorted(r["clients"].items()):
        causes = ", ".join(f"{k} {v}" for k, v in sorted(c["causes"].items())) or "none"
        idle = ", ".join("?" if i is None else str(i) for i in c["idle_ms"]) or "-"
        out.append(f"{name}: began {c['began']}, ended {c['ended']} ({causes}); "
                   f"idle_ms {idle}; silent closes {c['silent']}; drops {c['drops']}; "
                   f"open at the start {c['open_at_start']}, at the end {c['open_at_end']}")
    out.append(f"drops {len(r['drops'])}")
    for d in r["drops"]:
        out.append(f"  {d['at']} {d['client']} cause={d['cause']} idle_ms={d['idle_ms']} "
                   f"client_idle_ms={d['client_idle_ms']} came_back={d['came_back']} "
                   f"replaced={d['replaced']} silent={d['silent']}")
    return "\n".join(out)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--since", required=True, help="UTC start, e.g. 2026-12-03T14:05Z")
    p.add_argument("--hours", type=float, default=2.0)
    p.add_argument("--until", help="UTC end; overrides --hours")
    p.add_argument("--reconnect", type=float, default=120.0,
                   help="seconds either side of a socket-close within which a begin by the "
                        "same client makes it a drop")
    p.add_argument("--silent-ms", type=int, default=25000,
                   help="idle_ms at or above which a socket-close is marked silent")
    p.add_argument("--log-dir", type=Path, default=LOG_DIR)
    p.add_argument("--json", action="store_true")
    a = p.parse_args(argv)
    since = parse_time(a.since)
    until = parse_time(a.until) if a.until else since + timedelta(hours=a.hours)
    r = report(events(read_logs(a.log_dir)), since, until, a.reconnect, a.silent_ms)
    print(json.dumps(r, indent=2) if a.json else render(r))
    return 0


if __name__ == "__main__":
    sys.exit(main())
